use crate::{
    ioc_reader,
    repository::{all, find_process, id, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage::{ProcessView, SocketView};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    net::{IpAddr, SocketAddr},
};

mod peer_service;

const KINDS: &[&str] = &[
    "socket",
    "timewait",
    "conntrack",
    "arp",
    "session",
    "control_socket",
    "pod_relation",
];
const SCOPES: &[&str] = &["loop", "cluster", "external_candidate", "unknown"];
const SOCKET_GROUPS: &[&str] = &["unix", "netlink", "tcp_listen", "no_peer"];
const QUEUE_FIELDS: [&str; 3] = [
    "receive_unread_bytes",
    "send_not_sent_bytes",
    "send_unacknowledged_bytes",
];

pub fn evidence_id(kind: &str, node: Option<&str>, key: impl serde::Serialize) -> String {
    id(kind, (node, key))
}

fn row(c: &Catalog, kind: &str, node_id: &str, id: String, key: Value, observed: Value) -> Value {
    json!({
        "id": id,
        "kind": kind,
        "node_id": node_id,
        "node_name": c.node_name(node_id),
        "source_record_id": key,
        "observed": observed
    })
}

fn endpoint(ip: Option<&str>, port: Option<i64>) -> Value {
    ip.map(|ip| json!({"address": ip, "port": port}))
        .unwrap_or(Value::Null)
}

fn is_tcp_socket(row: &Value) -> bool {
    row["kind"] == "socket"
        && row["observed"]["protocol"]
            .as_str()
            .is_some_and(|p| p.eq_ignore_ascii_case("tcp"))
}

fn is_listening(state: Option<&str>) -> bool {
    state.is_some_and(|state| state.eq_ignore_ascii_case("LISTEN"))
}

fn socket_group(protocol: &str, family: &str, state: Option<&str>, has_peer: bool) -> Option<&'static str> {
    if family.eq_ignore_ascii_case("AF_UNIX") || protocol.eq_ignore_ascii_case("AF_UNIX") || protocol.eq_ignore_ascii_case("unix") {
        Some("unix")
    } else if family.eq_ignore_ascii_case("AF_NETLINK") || protocol.eq_ignore_ascii_case("AF_NETLINK") || protocol.eq_ignore_ascii_case("netlink") {
        Some("netlink")
    } else if protocol.eq_ignore_ascii_case("TCP") && is_listening(state) {
        Some("tcp_listen")
    } else {
        (!has_peer).then_some("no_peer")
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct Peer {
    ip: IpAddr,
    port: Option<u16>,
}

fn socket_evidence_id(socket: &SocketView) -> String {
    evidence_id("socket", Some(socket.node_id.as_str()), &socket.sock_addr)
}

#[derive(Default)]
struct ProcessOwners<'a> {
    by_key: HashMap<(&'a str, &'a str), &'a ProcessView>,
    by_pid: HashMap<(&'a str, i64), Option<&'a ProcessView>>,
}

impl<'a> ProcessOwners<'a> {
    fn index(processes: &'a [ProcessView]) -> Self {
        let mut owners = Self::default();
        for process in processes {
            owners
                .by_key
                .insert((process.node_id.as_str(), process.process_key.as_str()), process);
            owners
                .by_pid
                .entry((process.node_id.as_str(), process.host_pid))
                .and_modify(|owner| *owner = None)
                .or_insert(Some(process));
        }
        owners
    }

    fn by_process_key(&self, node_id: &str, key: &str) -> Option<&'a ProcessView> {
        self.by_key.get(&(node_id, key)).copied()
    }

    fn unique_pid(&self, node_id: &str, pid: i64) -> Option<&'a ProcessView> {
        self.by_pid.get(&(node_id, pid)).copied().flatten()
    }
}

impl Peer {
    fn from_parts(address: Option<&str>, port: Option<i64>) -> Option<Self> {
        let ip = address?.parse::<IpAddr>().ok()?.to_canonical();
        let port = port.map(u16::try_from).transpose().ok()?;
        (!ip.is_unspecified()).then_some(Self { ip, port })
    }

    fn from_saved(value: &str) -> Option<Self> {
        let clean = value
            .strip_prefix("tcp:")
            .or_else(|| value.strip_prefix("udp:"))
            .unwrap_or(value);
        if let Ok(socket) = clean.parse::<SocketAddr>() {
            return Self::from_parts(Some(&socket.ip().to_string()), Some(socket.port().into()));
        }
        let address_only = Self::from_parts(Some(clean), None);
        let legacy_endpoint = clean.rsplit_once(':').and_then(|(host, port)| {
            Self::from_parts(Some(host), Some(i64::from(port.parse::<u16>().ok()?)))
        });
        match (address_only, legacy_endpoint) {
            (Some(_), Some(_)) => None,
            (a, b) => a.or(b),
        }
    }

    fn id(self) -> String {
        id("peer", (self.ip.to_string(), self.port))
    }
}

#[derive(Clone)]
struct PodRef {
    pod_uid: String,
    name: Option<String>,
    namespace: Option<String>,
}

struct Network<'a, 'config> {
    catalog: &'a Catalog<'config>,
    filters: &'a Filters,
    process: Option<ProcessView>,
    processes: &'a [ProcessView],
    pod_ips: BTreeSet<IpAddr>,
    dnat_service_ips: BTreeSet<IpAddr>,
    unique_pod_by_node_ip: HashMap<(String, IpAddr), PodRef>,
}

impl<'a, 'config> Network<'a, 'config> {
    fn new(catalog: &'a Catalog<'config>, filters: &'a Filters) -> Result<Self, ApiError> {
        let process = filters
            .process_id
            .as_deref()
            .map(|id| find_process(catalog, id))
            .transpose()?;
        let processes = catalog.processes()?;
        let pods = catalog.pods()?;
        let mut pod_ips = BTreeSet::new();
        let mut ip_counts: HashMap<(String, IpAddr), usize> = HashMap::new();
        let mut raw_pods: Vec<(String, IpAddr, PodRef)> = Vec::new();
        for p in pods {
            if let Some(ip) = p
                .pod_ip
                .as_deref()
                .and_then(|s| s.parse::<IpAddr>().ok())
                .map(|ip| ip.to_canonical())
            {
                pod_ips.insert(ip);
                *ip_counts.entry((p.node_id.clone(), ip)).or_default() += 1;
                raw_pods.push((
                    p.node_id.clone(),
                    ip,
                    PodRef {
                        pod_uid: p.pod_uid.clone(),
                        name: p.pod_name.clone(),
                        namespace: p.pod_namespace.clone(),
                    },
                ));
            }
        }
        let mut unique_pod_by_node_ip = HashMap::new();
        for (nid, ip, pref) in raw_pods {
            if ip_counts.get(&(nid.clone(), ip)) == Some(&1) {
                unique_pod_by_node_ip.insert((nid, ip), pref);
            }
        }
        // Auto-discover Kubernetes ClusterIP Service VIPs proven by kernel conntrack DNAT
        // (`translated == 1` where `reply_src_ip` is an observed Pod/Node IP).
        let mut dnat_service_ips = BTreeSet::new();
        if let Ok(ct_page) = catalog.reader.conntrack(&all(), None, None, None, false) {
            for ct in ct_page.items {
                if ct.translated {
                    let orig_dst = ct.orig_dst_ip.parse::<IpAddr>().ok().map(|ip| ip.to_canonical());
                    let reply_src = ct.reply_src_ip.parse::<IpAddr>().ok().map(|ip| ip.to_canonical());
                    if let (Some(vip), Some(backend)) = (orig_dst, reply_src) {
                        if pod_ips.contains(&backend) && !pod_ips.contains(&vip) {
                            dnat_service_ips.insert(vip);
                        }
                    }
                }
            }
        }
        Ok(Self {
            catalog,
            filters,
            process,
            processes,
            pod_ips,
            dnat_service_ips,
            unique_pod_by_node_ip,
        })
    }

    fn matches(&self, node_id: &str, pods: &[&str], process_ids: &[String]) -> bool {
        self.catalog.matches_node(self.filters, node_id)
            && self
                .filters
                .pod_uid
                .as_deref()
                .is_none_or(|uid| pods.contains(&uid))
            && self
                .process
                .as_ref()
                .is_none_or(|p| process_ids.contains(&self.catalog.process_id(p)))
    }

    fn scope(&self, ip: IpAddr) -> &'static str {
        if ip.is_loopback() {
            "loop"
        } else if self.pod_ips.contains(&ip)
            || self.dnat_service_ips.contains(&ip)
            || self.catalog.config.service_ips.contains(&ip)
            || self
                .catalog
                .config
                .cluster_cidr
                .iter()
                .any(|n| n.contains(&ip))
        {
            "cluster"
        } else if public_address(ip) {
            "external_candidate"
        } else {
            "unknown"
        }
    }

    fn set_peer(&self, row: &mut Value, peer: Option<Peer>, raw: Value) {
        if let Some(peer) = peer {
            let address = peer.ip.to_string();
            row["peer"] = json!({"address": address, "port": peer.port});
            row["peer_id"] = json!(peer.id());
            row["scope"] = json!(self.scope(peer.ip));
        } else {
            row["peer"] = raw;
            row["scope"] = json!("unknown");
        }
    }

    fn rows(
        &self,
        kind: Option<&str>,
        include_fds: bool,
        detail_id: Option<&str>,
    ) -> Result<(Vec<Value>, Value), ApiError> {
        let c = self.catalog;
        let wants = |category: &str| kind.is_none_or(|k| k == category);
        let mut rows = Vec::new();
        let mut features = serde_json::Map::new();
        let owners_idx = ProcessOwners::index(self.processes);

        if wants("socket") || wants("timewait") {
            let all_sockets = c.sockets()?;
            let live_sockets: Vec<&SocketView> =
                all_sockets.iter().filter(|s| !s.is_timewait).collect();

            if wants("socket") {
                let receivers = peer_service::Receivers::collect(c, &live_sockets, &owners_idx)?;
                for socket in &live_sockets {
                    let node_id = socket.node_id.as_str();
                    let owners: Vec<&ProcessView> = socket
                        .owners
                        .iter()
                        .filter_map(|o| {
                            owners_idx
                                .by_process_key(node_id, &o.process_key)
                                .or_else(|| owners_idx.unique_pid(node_id, o.host_pid))
                        })
                        .collect();
                    let pods: Vec<&str> = owners
                        .iter()
                        .filter_map(|p| p.pod_uid.as_deref())
                        .collect();
                    let process_ids: Vec<String> =
                        owners.iter().map(|p| c.process_id(p)).collect();
                    if !self.matches(node_id, &pods, &process_ids) {
                        continue;
                    }
                    let descriptors: Vec<Value> = socket
                        .owners
                        .iter()
                        .map(|o| json!({"host_pid": o.host_pid, "fd": o.fd}))
                        .collect();
                    let owner_pids: Vec<i64> = socket
                        .owners
                        .iter()
                        .map(|o| o.host_pid)
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect();
                    let recovered_bytes = socket
                        .bytes_sent
                        .unwrap_or(0)
                        .saturating_add(socket.bytes_received.unwrap_or(0));
                    let mut item = row(
                        c,
                        "socket",
                        node_id,
                        socket_evidence_id(socket),
                        json!(socket.sock_addr),
                        json!({
                            "socket_address": socket.sock_addr,
                            "protocol": socket.protocol,
                            "family": socket.family,
                            "netns": socket.netns_inum,
                            "unix_path": socket.unix_path,
                            "owner_pids": owner_pids,
                            "descriptors": descriptors,
                            "bytes_sent": socket.bytes_sent,
                            "bytes_received": socket.bytes_received,
                            "has_ktls": socket.has_ktls,
                            "payload_recovered_bytes": (recovered_bytes > 0).then_some(recovered_bytes)
                        }),
                    );
                    item["owner_process_ids"] = json!(process_ids);
                    if include_fds {
                        item["owner_labels"] = json!(owners
                            .iter()
                            .map(|p| format!("{} / PID {}", p.comm, p.host_pid))
                            .collect::<Vec<_>>());
                    }
                    item["pod_uids"] = json!(pods.into_iter().collect::<BTreeSet<_>>());
                    let owner_pods = owners
                        .iter()
                        .filter_map(|p| {
                            let uid = p.pod_uid.as_deref()?;
                            Some((
                                uid,
                                json!({ "pod_uid": uid, "name": p.pod_name, "namespace": p.pod_namespace }),
                            ))
                        })
                        .collect::<BTreeMap<_, _>>();
                    item["owner_pods"] = json!(owner_pods.into_values().collect::<Vec<_>>());
                    item["local"] = endpoint(socket.src_ip.as_deref(), socket.src_port);
                    let port = socket.dst_port.filter(|port| u16::try_from(*port).is_ok());
                    let peer = Peer::from_parts(socket.dst_ip.as_deref(), port);
                    if let Some(group) = socket_group(
                        &socket.protocol,
                        &socket.family,
                        Some(&socket.state),
                        peer.is_some(),
                    ) {
                        item["socket_group"] = json!(group);
                        item["peer"] = Value::Null;
                    } else {
                        self.set_peer(&mut item, peer, Value::Null);
                        item["peer_service"] =
                            json!(peer.and_then(|peer| receivers.find(c, socket, peer)));
                    }
                    item["state"] = json!(socket.state);
                    rows.push(item);
                }
            }

            if wants("timewait") {
                for t in all_sockets
                    .iter()
                    .filter(|s| s.is_timewait && self.matches(&s.node_id, &[], &[]))
                {
                    let mut item = row(
                        c,
                        "timewait",
                        &t.node_id,
                        evidence_id("timewait", Some(t.node_id.as_str()), (&t.sock_addr, t.netns_inum)),
                        json!(t.sock_addr),
                        json!({"netns": t.netns_inum}),
                    );
                    item["local"] = endpoint(t.src_ip.as_deref(), t.src_port);
                    self.set_peer(
                        &mut item,
                        Peer::from_parts(t.dst_ip.as_deref(), t.dst_port),
                        endpoint(t.dst_ip.as_deref(), t.dst_port),
                    );
                    item["state"] = json!(t.state);
                    rows.push(item);
                }
            }
        }

        if wants("conntrack") {
            for t in c
                .reader
                .conntrack(&all(), None, None, None, false)?
                .items
            {
                let mut pod_refs: Vec<&PodRef> = Vec::new();
                for cand in [&t.orig_src_ip, &t.orig_dst_ip] {
                    if let Ok(ip) = cand.parse::<IpAddr>() {
                        if let Some(pref) = self
                            .unique_pod_by_node_ip
                            .get(&(t.node_id.clone(), ip.to_canonical()))
                        {
                            if !pod_refs.iter().any(|p| p.pod_uid == pref.pod_uid) {
                                pod_refs.push(pref);
                            }
                        }
                    }
                }
                let pods: Vec<&str> = pod_refs.iter().map(|p| p.pod_uid.as_str()).collect();
                if !self.matches(&t.node_id, &pods, &[]) {
                    continue;
                }
                let mut item = row(
                    c,
                    "conntrack",
                    &t.node_id,
                    evidence_id("conntrack", Some(t.node_id.as_str()), &t.ct_addr),
                    json!(t.ct_addr),
                    json!({
                        "protocol": t.protocol,
                        "status_bits": t.status_bits,
                        "translated": t.translated,
                        "original_source": endpoint(Some(&t.orig_src_ip), Some(t.orig_src_port)),
                        "original_destination": endpoint(Some(&t.orig_dst_ip), Some(t.orig_dst_port)),
                        "reply_source": endpoint(Some(&t.reply_src_ip), Some(t.reply_src_port)),
                        "reply_destination": endpoint(Some(&t.reply_dst_ip), Some(t.reply_dst_port))
                    }),
                );
                item["pod_uids"] = json!(pods);
                item["owner_pods"] = json!(pod_refs
                    .iter()
                    .map(|p| json!({
                        "pod_uid": p.pod_uid,
                        "name": p.name,
                        "namespace": p.namespace
                    }))
                    .collect::<Vec<_>>());
                item["local"] = item["observed"]["original_source"].clone();
                let original_destination = item["observed"]["original_destination"].clone();
                self.set_peer(
                    &mut item,
                    Peer::from_parts(Some(&t.orig_dst_ip), Some(t.orig_dst_port)),
                    original_destination,
                );
                item["state"] = json!("conntrack");
                rows.push(item);
            }
        }

        if wants("arp") {
            for t in c
                .reader
                .neighbors(&all(), None, None, None, None)?
                .items
                .into_iter()
                .filter(|r| self.matches(&r.node_id, &[], &[]))
            {
                let mut item = row(
                    c,
                    "arp",
                    &t.node_id,
                    evidence_id("arp", Some(t.node_id.as_str()), &t.neigh_addr),
                    json!(t.neigh_addr),
                    json!({"mac": t.mac_addr, "interface": t.dev_name}),
                );
                self.set_peer(
                    &mut item,
                    Peer::from_parts(Some(&t.ip_addr), None),
                    endpoint(Some(&t.ip_addr), None),
                );
                item["state"] = json!(t.state);
                rows.push(item);
            }
        }

        if wants("session") {
            for t in c
                .reader
                .sessions(&all(), None, None, None, None, false, None)?
                .items
            {
                let owners = t
                    .process_key
                    .as_deref()
                    .and_then(|key| owners_idx.by_process_key(&t.node_id, key))
                    .map(|p| vec![c.process_id(p)])
                    .unwrap_or_default();
                let pods = t.pod_uid.as_deref().into_iter().collect::<Vec<_>>();
                if !self.matches(&t.node_id, &pods, &owners) {
                    continue;
                }
                let id = evidence_id("session", None, &t.session_id);
                let selected = detail_id == Some(id.as_str());
                let method_or_status = t
                    .method
                    .clone()
                    .or_else(|| t.status_code.map(|c| c.to_string()));
                let mut item = row(
                    c,
                    "session",
                    &t.node_id,
                    id,
                    json!(t.session_id),
                    json!({
                        "protocol": t.protocol,
                        "direction": t.direction,
                        "source_kind": t.source_kind,
                        "temporal_state": t.temporal_state,
                        "decrypted": t.decrypted,
                        "host_pid": t.host_pid,
                        "fd": t.fd,
                        "byte_length": t.byte_length,
                        "method_or_status": method_or_status,
                        "tls_sni": t.tls_sni,
                        "tls_cipher": t.tls_cipher,
                        "content_sha256": t.content_sha256
                    }),
                );
                if selected {
                    let observed = &mut item["observed"];
                    observed["path_or_uri"] = json!(t.path_or_uri);
                    observed["preview_utf8"] = json!(t.preview_text);
                    if let Some(ref sha) = t.content_sha256 {
                        if let Ok(b) = c.reader.read_bytes_by_sha256(sha, 0, 1024, "hex", false) {
                            observed["preview_hex"] = json!(b.data);
                        }
                    }
                }
                item["local"] = json!(t.local_endpoint);
                self.set_peer(
                    &mut item,
                    t.remote_endpoint.as_deref().and_then(Peer::from_saved),
                    json!(t.remote_endpoint),
                );
                item["owner_process_ids"] = json!(owners);
                rows.push(item);
            }
        }

        if wants("control_socket") {
            let cri_sessions: Vec<_> = c
                .reader
                .sessions(&all(), None, Some("control_socket_call"), None, None, false, None)?
                .items;
            let control_socks: Vec<_> = c
                .sockets()?
                .iter()
                .filter(|s| {
                    s.unix_path.as_deref().is_some_and(|p| {
                        p.contains("containerd") || p.contains("cri") || p.contains("docker.sock")
                    })
                })
                .collect();
            features.insert(
                "control_socket".into(),
                json!({
                    "available": !control_socks.is_empty() || !cri_sessions.is_empty(),
                    "status": if !control_socks.is_empty() || !cri_sessions.is_empty() { "available" } else { "empty" },
                    "reasons": []
                }),
            );
            for s in control_socks {
                let owners: Vec<&ProcessView> = s
                    .owners
                    .iter()
                    .filter_map(|o| owners_idx.by_process_key(&s.node_id, &o.process_key))
                    .collect();
                let pods: Vec<&str> = owners.iter().filter_map(|p| p.pod_uid.as_deref()).collect();
                let owner_ids: Vec<String> = owners.iter().map(|p| c.process_id(p)).collect();
                if !self.matches(&s.node_id, &pods, &owner_ids) {
                    continue;
                }
                let calls: Vec<Value> = cri_sessions
                    .iter()
                    .filter(|cs| cs.node_id == s.node_id && cs.sock_addr.as_deref() == Some(s.sock_addr.as_str()))
                    .map(|cs| {
                        json!({
                            "id": cs.session_id,
                            "method": cs.method.as_deref().or(cs.path_or_uri.as_deref()),
                            "status": cs.temporal_state,
                            "grpc_status": cs.status_code
                        })
                    })
                    .collect();
                let mut item = row(
                    c,
                    "control_socket",
                    &s.node_id,
                    evidence_id("control_socket", Some(s.node_id.as_str()), &s.sock_addr),
                    json!(s.sock_addr),
                    json!({
                        "paths": s.unix_path.iter().collect::<Vec<_>>(),
                        "holders": s.owners,
                        "calls": calls
                    }),
                );
                item["state"] = json!(s.state);
                item["owner_process_ids"] = json!(owner_ids);
                rows.push(item);
            }
        }

        if wants("pod_relation") && self.process.is_none() {
            for t in c
                .reader
                .peer_relations(&all(), None, None, None, false)?
                .items
            {
                let source_matches = self
                    .filters
                    .node
                    .as_ref()
                    .is_none_or(|_| c.matches_node(self.filters, &t.src_node_id))
                    && self
                        .filters
                        .pod_uid
                        .as_deref()
                        .is_none_or(|uid| t.src_pod_uid.as_deref() == Some(uid));
                let destination_matches = self
                    .filters
                    .node
                    .as_ref()
                    .is_none_or(|_| c.matches_node(self.filters, &t.dst_node_id))
                    && self
                        .filters
                        .pod_uid
                        .as_deref()
                        .is_none_or(|uid| t.dst_pod_uid.as_deref() == Some(uid));
                if !source_matches && !destination_matches {
                    continue;
                }
                let mut item = row(
                    c,
                    "pod_relation",
                    &t.src_node_id,
                    evidence_id("pod_relation", Some(t.src_node_id.as_str()), &t.relation_id),
                    json!(t.relation_id),
                    json!({
                        "relation_kind": t.relation_kind,
                        "tier": t.tier,
                        "flow_category": t.flow_category,
                        "source_node": c.node_name(&t.src_node_id),
                        "destination_node": c.node_name(&t.dst_node_id),
                        "source_pod_uid": t.src_pod_uid,
                        "destination_pod_uid": t.dst_pod_uid
                    }),
                );
                item["local"] = json!(t.src_endpoint);
                self.set_peer(
                    &mut item,
                    Peer::from_saved(&t.dst_endpoint),
                    json!(t.dst_endpoint),
                );
                rows.push(item);
            }
        }

        rows.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        rows.dedup_by(|a, b| a["id"] == b["id"]);
        Ok((rows, Value::Object(features)))
    }
}

fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (18..20).contains(&b))
                && !(a == 192 && b == 0 && c == 0)
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return public_address(mapped.into());
            }
            let parts = ip.segments();
            (parts[0] & 0xe000) == 0x2000 && !(parts[0] == 0x2001 && parts[1] == 0xdb8)
        }
    }
}

pub fn summary(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (rows, features) = Network::new(c, f)?.rows(None, false, None)?;
    let mut counts: BTreeMap<&str, usize> = KINDS.iter().map(|&kind| (kind, 0)).collect();
    let empty_scopes = || {
        SCOPES
            .iter()
            .map(|&scope| (scope, 0usize))
            .collect::<BTreeMap<_, _>>()
    };
    let mut scope_counts = empty_scopes();
    let mut socket_groups: BTreeMap<&str, usize> =
        SOCKET_GROUPS.iter().map(|&group| (group, 0)).collect();
    let mut pods = BTreeMap::new();
    let mut tcp_socket_count = 0;
    let no_owner = [Value::Null];
    for entry in &rows {
        let kind = entry["kind"].as_str().unwrap();
        *counts.entry(kind).or_default() += 1;
        if kind != "socket" {
            continue;
        }
        tcp_socket_count += usize::from(is_tcp_socket(entry));
        if let Some(group) = entry["socket_group"].as_str() {
            *socket_groups.entry(group).or_default() += 1;
            continue;
        }
        let scope = entry["scope"].as_str().unwrap_or("unknown");
        *scope_counts.entry(scope).or_default() += 1;
        let owners = entry["owner_pods"]
            .as_array()
            .filter(|r| !r.is_empty())
            .map(Vec::as_slice)
            .unwrap_or(&no_owner);
        for owner in owners {
            let key = (entry["node_id"].as_str(), owner["pod_uid"].as_str());
            let (_, scopes) = pods.entry(key).or_insert_with(|| {
                (
                    json!({
                        "node": entry["node_id"],
                        "node_name": entry["node_name"],
                        "pod_uid": owner["pod_uid"],
                        "name": owner["name"],
                        "namespace": owner["namespace"]
                    }),
                    empty_scopes(),
                )
            });
            *scopes.entry(scope).or_default() += 1;
        }
    }
    let mut pods: Vec<_> = pods
        .into_values()
        .map(|(mut row, scopes)| {
            row["socket_count"] = json!(scopes.values().sum::<usize>());
            row["scopes"] = json!(scopes);
            row
        })
        .collect();
    pods.sort_by_key(|p| {
        (
            p["pod_uid"].is_null(),
            std::cmp::Reverse(p["socket_count"].as_u64()),
        )
    });
    Ok(json!({
        "counts": counts,
        "features": features,
        "tcp_socket_count": tcp_socket_count,
        "socket_peer_count": scope_counts.values().sum::<usize>(),
        "socket_scopes": scope_counts,
        "socket_groups": socket_groups,
        "socket_pods": pods
    }))
}

fn row_flow_tuple(r: &Value) -> Option<(String, String, i64, String, i64)> {
    let nid = r["node_id"].as_str()?.to_string();
    let sip = r["local"]["address"].as_str()?.parse::<IpAddr>().ok()?.to_canonical().to_string();
    let sport = r["local"]["port"].as_i64()?;
    let dip = r["peer"]["address"].as_str()?.parse::<IpAddr>().ok()?.to_canonical().to_string();
    let dport = r["peer"]["port"].as_i64()?;
    Some((nid, sip, sport, dip, dport))
}

fn append_residual_external_conntrack(
    network: &Network<'_, '_>,
    socket_rows: &[Value],
    out: &mut Vec<Value>,
) -> Result<(), ApiError> {
    let live_tuples: BTreeSet<(String, String, i64, String, i64)> =
        socket_rows.iter().filter_map(row_flow_tuple).collect();
    let (ct_rows, _) = network.rows(Some("conntrack"), false, None)?;
    for row in ct_rows {
        if row["scope"] != "external_candidate" {
            continue;
        }
        if let Some(tuple) = row_flow_tuple(&row) {
            if live_tuples.contains(&tuple) {
                continue;
            }
        }
        out.push(row);
    }
    Ok(())
}

pub fn peers(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    let network = Network::new(c, f)?;
    let (mut rows, _) = network.rows(Some("socket"), false, None)?;
    if f.scope.is_none() || f.scope.as_deref() == Some("external_candidate") {
        let sockets_snapshot = rows.clone();
        append_residual_external_conntrack(&network, &sockets_snapshot, &mut rows)?;
    }
    let mut groups = BTreeMap::<Peer, (Value, Vec<Value>, BTreeSet<String>)>::new();
    for r in rows {
        let Some(peer) =
            Peer::from_parts(r["peer"]["address"].as_str(), r["peer"]["port"].as_i64())
        else {
            continue;
        };
        if f.scope.as_deref().is_some_and(|scope| r["scope"] != scope) {
            continue;
        }
        let (group, ids, pods) = groups.entry(peer).or_insert_with(|| {
            let address = peer.ip.to_string();
            (
                json!({
                    "peer_id": peer.id(),
                    "ip": address,
                    "port": peer.port,
                    "scope": r["scope"],
                    "id": peer.id(),
                    "address": address,
                    "peer_service_kind": r["peer_service"]["kind"]
                }),
                vec![],
                BTreeSet::new(),
            )
        });
        if group["peer_service_kind"] != r["peer_service"]["kind"] {
            group["peer_service_kind"] = Value::Null;
        }
        ids.push(r["id"].clone());
        pods.extend(
            r["pod_uids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_owned),
        );
    }
    let mut groups: Vec<_> = groups
        .into_values()
        .map(|(mut row, ids, pods)| {
            row["socket_count"] = json!(ids.len());
            row["evidence_ids"] = json!(ids.into_iter().take(20).collect::<Vec<_>>());
            row["pod_uid"] = json!((pods.len() == 1).then(|| pods.first()).flatten());
            row["attribution_status"] = json!(match pods.len() {
                0 => "unknown",
                1 => "single_pod",
                _ => "multiple_pods",
            });
            row
        })
        .collect();
    groups.sort_by_key(|r| std::cmp::Reverse(r["socket_count"].as_u64().unwrap_or_default()));
    Ok(f.page(groups))
}

fn queue_bytes_json(bytes: [Option<u64>; 3]) -> Value {
    Value::Object(
        QUEUE_FIELDS
            .into_iter()
            .zip(bytes)
            .map(|(key, value)| (key.into(), json!(value)))
            .collect(),
    )
}

fn wrapping_u32_diff(a: Option<i64>, b: Option<i64>) -> Option<u64> {
    let (a, b) = (a?, b?);
    let diff = (a as u32).wrapping_sub(b as u32);
    (diff <= 64 * 1024 * 1024).then_some(u64::from(diff))
}

pub fn tcp_queues(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    if f.socket_evidence_id
        .as_deref()
        .is_some_and(|id| !id.starts_with("socket_"))
    {
        return Err(ApiError::Invalid);
    }

    let mut skb_bytes: HashMap<(String, String), u64> = HashMap::new();
    for buf in c
        .reader
        .data_buffers(&all(), Some("socket_skb"), None, None, None)?
        .items
    {
        if let Some(sa) = buf.sock_addr {
            *skb_bytes.entry((buf.node_id, sa)).or_default() += buf.byte_length.max(0) as u64;
        }
    }

    let sock_by_key: HashMap<(&str, &str), &SocketView> = c
        .sockets()?
        .iter()
        .map(|s| ((s.node_id.as_str(), s.sock_addr.as_str()), s))
        .collect();

    let mut total_bytes = [None; 3];
    let mut items = Vec::new();
    let network = Network::new(c, f)?;
    let (rows, _) = network.rows(Some("socket"), true, None)?;
    for mut row in rows {
        if !is_tcp_socket(&row)
            || is_listening(row["state"].as_str())
            || f.socket_evidence_id
                .as_deref()
                .is_some_and(|id| row["id"] != id)
            || f.peer_id
                .as_deref()
                .is_some_and(|peer| row["peer_id"] != peer)
            || f.scope
                .as_deref()
                .is_some_and(|scope| row["scope"] != scope)
        {
            continue;
        }
        let (Some(nid), Some(sa)) = (
            row["node_id"].as_str(),
            row["observed"]["socket_address"].as_str(),
        ) else {
            continue;
        };
        let Some(sock) = sock_by_key.get(&(nid, sa)) else {
            continue;
        };
        let rx_unread = wrapping_u32_diff(sock.rcv_nxt, sock.copied_seq);
        let tx_unack = wrapping_u32_diff(sock.snd_nxt, sock.snd_una);
        let recovered = skb_bytes.get(&(nid.to_string(), sa.to_string())).copied();
        if rx_unread.is_none() && tx_unack.is_none() && recovered.is_none() {
            continue;
        }
        let bytes = [rx_unread, None, tx_unack];
        for (total, value) in total_bytes.iter_mut().zip(bytes) {
            if let Some(value) = value {
                *total = Some(total.unwrap_or_default() + value);
            }
        }
        let mut values = queue_bytes_json(bytes);
        values["payload_recovered_bytes"] = json!(recovered);
        values["payload_status"] = json!(if recovered.is_some() { "recovered" } else { "empty" });
        row["queue"] = values;
        expose_evidence(&mut row);
        items.push(row);
    }
    let mut page = f.page(items);
    page["queue_totals"] = queue_bytes_json(total_bytes);
    Ok(page)
}

pub fn evidence(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    Filters::require_values(f.protocol.as_deref(), &["tcp"])?;
    Filters::require_values(f.socket_group.as_deref(), SOCKET_GROUPS)?;
    let implied_kind = id.and_then(|id| {
        KINDS.iter().copied().find(|kind| {
            id.strip_prefix(kind)
                .is_some_and(|tail| tail.starts_with('_'))
        })
    });
    let kind = f.kind.as_deref().or(implied_kind);
    let tcp_only = f.protocol.is_some();
    if (tcp_only || f.socket_group.is_some()) && kind != Some("socket") {
        return Err(ApiError::Invalid);
    }
    let network = Network::new(c, f)?;
    let combine_socket_and_residual_ct = id.is_none()
        && kind.is_none()
        && (f.scope.as_deref() == Some("external_candidate") || f.peer_id.is_some());
    let (mut rows, features) = if combine_socket_and_residual_ct {
        let (mut sock_rows, feats) = network.rows(Some("socket"), true, None)?;
        let snapshot = sock_rows.clone();
        append_residual_external_conntrack(&network, &snapshot, &mut sock_rows)?;
        (sock_rows, feats)
    } else {
        network.rows(kind, id.is_some() || tcp_only, id)?
    };
    if tcp_only {
        rows.retain(is_tcp_socket);
    }
    if let Some(id) = id {
        let mut item = rows
            .into_iter()
            .find(|r| r["id"] == id)
            .ok_or(ApiError::Missing)?;
        item["related_indicator_ids"] = json!(ioc_reader::indicators_for_evidence(c, id)?);
        expose_evidence(&mut item);
        return Ok(item);
    }
    if let Some(peer_id) = f.peer_id.as_deref() {
        let arp_sources = if kind.is_none_or(|k| k == "arp") {
            network
                .rows(Some("socket"), false, None)?
                .0
                .into_iter()
                .filter(|r| r["peer_id"] == peer_id)
                .filter_map(|r| {
                    Some((
                        r["node_id"].as_str()?.to_owned(),
                        r["peer"]["address"].as_str()?.to_owned(),
                    ))
                })
                .collect::<BTreeSet<_>>()
        } else {
            BTreeSet::new()
        };
        rows.retain_mut(|r| {
            if r["kind"] == "arp" {
                let match_address = r["node_id"]
                    .as_str()
                    .zip(r["peer"]["address"].as_str())
                    .is_some_and(|(node, ip)| {
                        r["peer_id"] == peer_id || arp_sources.contains(&(node.into(), ip.into()))
                    });
                if match_address {
                    r["peer_match"] = json!("address_only");
                }
                match_address
            } else if r["peer_id"] == peer_id {
                r["peer_match"] = json!("endpoint");
                true
            } else {
                false
            }
        });
    }
    rows.retain(|r| {
        f.scope.as_deref().is_none_or(|scope| r["scope"] == scope)
            && f.socket_group
                .as_deref()
                .is_none_or(|group| r["socket_group"] == group)
    });
    let mut page = f.page(rows);
    if let Some(items) = page["items"].as_array_mut() {
        items.iter_mut().for_each(expose_evidence);
    }
    page["features"] = features;
    Ok(page)
}

fn expose_evidence(item: &mut Value) {
    item["evidence_id"] = item["id"].clone();
    item["details"] = item["observed"].clone();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_groups_separate_local_and_listening_sockets_from_ip_peers() {
        assert_eq!(socket_group("unix", "AF_UNIX", Some("ESTABLISHED"), false), Some("unix"));
        assert_eq!(socket_group("netlink", "AF_NETLINK", Some("CLOSE"), false), Some("netlink"));
        assert_eq!(socket_group("TCP", "AF_INET", Some("LISTEN"), false), Some("tcp_listen"));
        assert_eq!(socket_group("TCP", "AF_INET", Some("ESTABLISHED"), false), Some("no_peer"));
        assert_eq!(socket_group("TCP", "AF_INET", Some("ESTABLISHED"), true), None);
    }

    #[test]
    fn peer_identity_keeps_ports_and_normalizes_addresses() {
        let https = Peer::from_parts(Some("1.1.1.1"), Some(443)).unwrap();
        assert_ne!(https.id(), Peer::from_parts(Some("1.1.1.1"), Some(53)).unwrap().id());
        assert_eq!(https.id(), Peer::from_saved("tcp:[::ffff:1.1.1.1]:443").unwrap().id());
        assert_eq!(Peer::from_saved("[2001:db8::1]:443").unwrap().port, Some(443));
    }
}
