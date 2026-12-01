use crate::{
    ioc_reader,
    repository::{all, find_process, id, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use ipnet::IpNet;
use rrudrok_storage::diff::{diff_from_profiles, DiffOptions, PodDiffPair, PodDiffProfile};
use rrudrok_storage::reader::{DbCapabilities, FdView, NetView, ProcessView, SocketView};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    net::{IpAddr, SocketAddr},
};

mod peer_service;
mod pod_diff_evidence;

const KINDS: &[&str] = &[
    "socket",
    "timewait",
    "conntrack",
    "arp",
    "session",
    "control_socket",
    "pod_relation",
    "chain",
    "socket_reference",
];
const SCOPES: &[&str] = &["loop", "cluster", "external_candidate", "unknown"];
const SOCKET_GROUPS: &[&str] = &["unix", "netlink", "tcp_listen", "no_peer"];
// Stable Linux netfilter connection status bits.
const IPS_DST_NAT: i64 = 1 << 5;
const IPS_DST_NAT_DONE: i64 = 1 << 8;
const QUEUE_FIELDS: [&str; 3] = [
    "receive_unread_bytes",
    "send_not_sent_bytes",
    "send_unacknowledged_bytes",
];

fn trusted_pod_ip(ip: IpAddr, cluster_cidr: &[IpNet]) -> bool {
    cluster_cidr.is_empty() || cluster_cidr.iter().any(|cidr| cidr.contains(&ip))
}

fn peer_scope(
    ip: IpAddr,
    pod_ips: &BTreeSet<IpAddr>,
    service_ips: &BTreeSet<IpAddr>,
    cluster_cidr: &[IpNet],
) -> &'static str {
    if ip.is_loopback() {
        "loop"
    } else if pod_ips.contains(&ip)
        || service_ips.contains(&ip)
        || cluster_cidr.iter().any(|network| network.contains(&ip))
    {
        "cluster"
    } else {
        "external_candidate"
    }
}

pub fn evidence_id(kind: &str, node: Option<&str>, key: impl serde::Serialize) -> String {
    id(kind, (node, key))
}

fn kind_from_evidence_id(id: &str) -> Option<&'static str> {
    KINDS
        .iter()
        .copied()
        .filter(|kind| id.strip_prefix(kind).is_some_and(|tail| tail.starts_with('_')))
        .max_by_key(|kind| kind.len())
}

fn unmatched_socket_references<'a>(
    fds: &'a [FdView],
    sockets: &[SocketView],
) -> BTreeMap<(String, String), Vec<&'a FdView>> {
    let saved = sockets
        .iter()
        .map(|socket| (socket.node_name.as_str(), socket.sock_address.as_str()))
        .collect::<BTreeSet<_>>();
    let mut missing = BTreeMap::<(String, String), Vec<&FdView>>::new();
    for fd in fds {
        if !fd.kind.as_deref().is_some_and(|kind| kind.eq_ignore_ascii_case("socket")) {
            continue;
        }
        let Some(address) = fd.sk_address.as_deref().filter(|address| !address.trim().is_empty()) else {
            continue;
        };
        if !saved.contains(&(fd.node_name.as_str(), address)) {
            missing
                .entry((fd.node_name.clone(), address.to_owned()))
                .or_default()
                .push(fd);
        }
    }
    missing
}

fn row(c: &Catalog, kind: &str, node: &str, id: String, key: Value, observed: Value) -> Value {
    json!({
        "id": id, "kind": kind, "node_id": c.node_id(node), "node_name": node,
        "source_record_id": key, "observed": observed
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

fn socket_group(protocol: &str, state: Option<&str>, has_peer: bool) -> Option<&'static str> {
    if protocol.eq_ignore_ascii_case("AF_UNIX") {
        Some("unix")
    } else if protocol.eq_ignore_ascii_case("AF_NETLINK") {
        Some("netlink")
    } else if protocol.eq_ignore_ascii_case("TCP") && is_listening(state) {
        Some("tcp_listen")
    } else {
        (!has_peer).then_some("no_peer")
    }
}

fn unknown_socket_reason(
    protocol: &str,
    state: Option<&str>,
    raw_ip: Option<&str>,
    raw_port: Option<i64>,
    peer: Option<Peer>,
) -> Option<&'static str> {
    let tcp = protocol.eq_ignore_ascii_case("TCP");
    let udp = protocol.eq_ignore_ascii_case("UDP");
    if peer.is_some() || !(tcp || udp) {
        return None;
    }
    if raw_ip.is_some_and(|ip| ip.parse::<IpAddr>().is_err()) {
        return Some("invalid_peer_ip");
    }
    const TCP_REMOTE_STATES: &[&str] = &[
        "SYN_SENT", "SYN_RECV", "ESTABLISHED", "FIN_WAIT1", "FIN_WAIT2", "TIME_WAIT",
        "CLOSE_WAIT", "LAST_ACK", "CLOSING", "NEW_SYN_RECV",
    ];
    if (tcp
        && state.is_some_and(|state| {
            TCP_REMOTE_STATES
                .iter()
                .any(|remote| state.eq_ignore_ascii_case(remote))
        })) || (udp && raw_port.is_some_and(|port| port > 0))
    {
        return Some("missing_peer_ip");
    }
    None
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct Peer {
    ip: IpAddr,
    port: Option<u16>,
}

fn socket_evidence_id(catalog: &Catalog, socket: &SocketView) -> String {
    socket.socket_id.map_or_else(
        || {
            evidence_id(
                "socket_local",
                Some(catalog.node_id(&socket.node_name)),
                (&socket.sock_address, socket.netns_inum),
            )
        },
        |id| evidence_id("socket", None, id),
    )
}

#[derive(Default)]
struct ProcessOwners<'a>(HashMap<(&'a str, i64), Option<&'a ProcessView>>);

impl<'a> ProcessOwners<'a> {
    fn index(processes: &'a [ProcessView]) -> Self {
        let mut owners = Self::default();
        for process in processes {
            owners
                .0
                .entry((&process.node_name, process.host_pid))
                .and_modify(|owner| *owner = None)
                .or_insert(Some(process));
        }
        owners
    }

    fn unique(&self, node: &str, pid: i64) -> Option<&'a ProcessView> {
        self.0.get(&(node, pid)).copied().flatten()
    }
}

impl Peer {
    fn from_parts(address: Option<&str>, port: Option<i64>) -> Option<Self> {
        let ip = address?.parse::<IpAddr>().ok()?.to_canonical();
        let port = port.and_then(|port| u16::try_from(port).ok());
        (!ip.is_unspecified()).then_some(Self { ip, port })
    }

    fn from_saved(value: &str) -> Option<Self> {
        if let Ok(socket) = value.parse::<SocketAddr>() {
            return Self::from_parts(Some(&socket.ip().to_string()), Some(socket.port().into()));
        }
        let address_only = Self::from_parts(Some(value), None);
        let legacy_endpoint = value.rsplit_once(':').and_then(|(host, port)| {
            let host = if let Some(host) = host.strip_prefix('[') {
                host.strip_suffix(']')?
            } else {
                host
            };
            Some((
                Self::from_parts(Some(host), port.parse::<i64>().ok())?,
                port.parse::<u16>().is_ok(),
            ))
        });
        match (address_only, legacy_endpoint) {
            // A legacy IPv6 string without brackets may describe either an IP or an IP and port.
            (Some(_), Some((_, true))) => None,
            (Some(address), _) => Some(address),
            (None, Some((peer, _))) => Some(peer),
            (None, None) => None,
        }
    }

    fn id(self) -> String {
        id("peer", (self.ip.to_string(), self.port))
    }
}

struct Network<'a, 'config> {
    catalog: &'a Catalog<'config>,
    filters: &'a Filters,
    process: Option<ProcessView>,
    processes: &'a [ProcessView],
    pod_ips: BTreeSet<IpAddr>,
}

impl<'a, 'config> Network<'a, 'config> {
    fn new(catalog: &'a Catalog<'config>, filters: &'a Filters) -> Result<Self, ApiError> {
        let process = filters
            .process_id
            .as_deref()
            .map(|id| find_process(catalog, id))
            .transpose()?;
        let processes = catalog.processes()?;
        let pod_ips = catalog
            .pods()?
            .iter()
            .filter_map(|p| p.pod_ip.as_deref()?.parse::<IpAddr>().ok())
            .map(|ip| ip.to_canonical())
            .filter(|ip| trusted_pod_ip(*ip, &catalog.config.cluster_cidr))
            .collect();
        Ok(Self {
            catalog,
            filters,
            process,
            processes,
            pod_ips,
        })
    }

    fn matches(&self, node: &str, pods: &[&str], process_ids: &[String]) -> bool {
        self.catalog.matches_node(self.filters, node)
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
        peer_scope(
            ip,
            &self.pod_ips,
            &self.catalog.config.service_ips,
            &self.catalog.config.cluster_cidr,
        )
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

    fn rows(&self, kind: Option<&str>, include_details: bool) -> Result<(Vec<Value>, Value), ApiError> {
        if kind == Some("chain") {
            return Ok((pod_diff_evidence::chain_rows(self)?, json!({})));
        }
        let c = self.catalog;
        let wants = |category: &str| kind.is_none_or(|k| k == category);
        let mut rows = Vec::new();
        let mut features = serde_json::Map::new();
        if KINDS[..4].iter().any(|k| wants(k)) {
            let NetView {
                sockets,
                timewait_sockets,
                conntrack,
                arp_neighbors,
            } = c.network_records()?.clone();
            if wants("socket") {
                let by_pid = ProcessOwners::index(self.processes);
                // The receiving side can be on a node outside the current view filters.
                let receivers = peer_service::Receivers::collect(c, &sockets, &by_pid)?;
                let fds = if include_details && !sockets.is_empty() {
                    c.file_descriptors()?
                } else {
                    &[]
                };
                let mut by_socket = HashMap::<(&str, &str), Vec<_>>::new();
                for fd in fds {
                    if let Some(address) = fd.sk_address.as_deref() {
                        by_socket
                            .entry((&fd.node_name, address))
                            .or_default()
                            .push(fd);
                    }
                }
                for socket in &sockets {
                    let node = socket.node_name.as_str();
                    let owners = socket
                        .owner_pids
                        .iter()
                        .filter_map(|pid| by_pid.unique(node, *pid))
                        .collect::<Vec<_>>();
                    let pods = owners
                        .iter()
                        .filter_map(|p| p.pod_uid.as_deref())
                        .collect::<Vec<_>>();
                    let process_ids = owners.iter().map(|p| c.process_id(p)).collect::<Vec<_>>();
                    if !self.matches(node, &pods, &process_ids) {
                        continue;
                    }
                    let descriptors: Vec<_> = by_socket
                        .get(&(node, &socket.sock_address))
                        .into_iter()
                        .flatten()
                        .filter(|fd| socket.owner_pids.contains(&fd.host_pid))
                        .map(|fd| json!({"host_pid": fd.host_pid, "fd": fd.fd}))
                        .collect();
                    let mut item = row(
                        c,
                        "socket",
                        node,
                        socket_evidence_id(c, socket),
                        json!(socket.socket_id),
                        json!({
                            "socket_address": socket.sock_address, "protocol": socket.protocol, "netns": socket.netns_inum,
                            "unix_path": socket.unix_path, "owner_pids": socket.owner_pids,
                            "descriptors": descriptors, "payload_recovered_bytes": socket.payload_recovered_bytes
                        }),
                    );
                    item["owner_process_ids"] = json!(process_ids);
                    if include_details {
                        item["owner_labels"] = json!(owners
                            .iter()
                            .map(|p| format!("{} / PID {}", p.comm, p.host_pid))
                            .collect::<Vec<_>>());
                    }
                    item["pod_uids"] = json!(pods.into_iter().collect::<BTreeSet<_>>());
                    let owner_pods = owners.iter().filter_map(|p| {
                        let uid = p.pod_uid.as_deref()?;
                        Some((uid, json!({ "pod_uid": uid, "name": p.pod_name, "namespace": p.pod_namespace })))
                    }).collect::<BTreeMap<_, _>>();
                    item["owner_pods"] = json!(owner_pods.into_values().collect::<Vec<_>>());
                    item["local"] = endpoint(socket.src_ip.as_deref(), socket.src_port);
                    let peer = Peer::from_parts(socket.dst_ip.as_deref(), socket.dst_port);
                    if let Some(reason) = unknown_socket_reason(
                        &socket.protocol,
                        socket.state.as_deref(),
                        socket.dst_ip.as_deref(),
                        socket.dst_port,
                        peer,
                    ) {
                        self.set_peer(
                            &mut item,
                            None,
                            endpoint(socket.dst_ip.as_deref(), socket.dst_port),
                        );
                        item["unknown_reason"] = json!(reason);
                        item["observed"]["unknown_reason"] = json!(reason);
                    } else if let Some(group) =
                        socket_group(&socket.protocol, socket.state.as_deref(), peer.is_some())
                    {
                        item["socket_group"] = json!(group);
                        item["peer"] = Value::Null;
                    } else {
                        self.set_peer(&mut item, peer, Value::Null);
                        item["peer_service"] =
                            json!(peer.and_then(|peer| receivers.find(c, socket, peer)));
                    }
                    if peer.is_some_and(|peer| peer.port.is_none()) && socket.dst_port.is_some() {
                        item["observed"]["destination_port_raw"] = json!(socket.dst_port);
                    }
                    item["state"] = json!(socket.state);
                    rows.push(item);
                }
            }
            for t in timewait_sockets
                .into_iter()
                .filter(|r| wants("timewait") && self.matches(&r.node_name, &[], &[]))
            {
                let node = &t.node_name;
                let mut item = row(
                    c,
                    "timewait",
                    node,
                    evidence_id(
                        "timewait",
                        Some(c.node_id(node)),
                        (&t.sk_address, t.netns_inum),
                    ),
                    json!(t.sk_address),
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
            for t in conntrack
                .into_iter()
                .filter(|r| wants("conntrack") && self.matches(&r.node_name, &[], &[]))
            {
                let node = &t.node_name;
                let mut item = row(
                    c,
                    "conntrack",
                    node,
                    evidence_id("conntrack", Some(c.node_id(node)), &t.ct_address),
                    json!(t.ct_address),
                    json!({
                        "protocol": t.protocol, "status_bits": t.status_bits,
                        "original_source": endpoint(t.orig_src_ip.as_deref(), t.orig_src_port),
                        "original_destination": endpoint(t.orig_dst_ip.as_deref(), t.orig_dst_port),
                        "reply_source": endpoint(t.reply_src_ip.as_deref(), t.reply_src_port),
                        "reply_destination": endpoint(t.reply_dst_ip.as_deref(), t.reply_dst_port)
                    }),
                );
                item["local"] = item["observed"]["original_source"].clone();
                let original_destination = item["observed"]["original_destination"].clone();
                let original_peer = Peer::from_parts(t.orig_dst_ip.as_deref(), t.orig_dst_port);
                let translated = destination_nat_peer(
                    original_peer,
                    Peer::from_parts(t.reply_src_ip.as_deref(), t.reply_src_port),
                    t.status_bits,
                );
                if translated.is_some() {
                    item["original_peer_id"] = json!(original_peer.map(Peer::id));
                    item["observed"]["peer_basis"] = json!("destination_nat");
                }
                self.set_peer(&mut item, translated.or(original_peer), original_destination);
                rows.push(item);
            }
            for t in arp_neighbors
                .into_iter()
                .filter(|r| wants("arp") && self.matches(&r.node_name, &[], &[]))
            {
                let node = &t.node_name;
                let mut item = row(
                    c,
                    "arp",
                    node,
                    evidence_id("arp", Some(c.node_id(node)), &t.neighbour_address),
                    json!(t.neighbour_address),
                    json!({"mac": t.mac_address, "interface": t.interface}),
                );
                self.set_peer(
                    &mut item,
                    Peer::from_parts(t.ip_address.as_deref(), None),
                    endpoint(t.ip_address.as_deref(), None),
                );
                item["state"] = json!(t.nud_state);
                rows.push(item);
            }
        }
        if wants("socket_reference") {
            if !c.has_network_table("kernel_fds") {
                features.insert("socket_reference".into(), json!({
                    "available": false, "reasons": ["kernel_fds_not_stored"]
                }));
            } else if let Ok(fds) = c.file_descriptors() {
                features.insert("socket_reference".into(), json!({"available": true, "reasons": []}));
                let mut owners_by_key = HashMap::<(&str, &str), Option<&ProcessView>>::new();
                for process in self.processes {
                    owners_by_key
                        .entry((&process.node_name, &process.process_key))
                        .and_modify(|owner| *owner = None)
                        .or_insert(Some(process));
                }
                for ((node, address), references) in
                    unmatched_socket_references(fds, &c.network_records()?.sockets)
                {
                    let mut owners = BTreeMap::<String, &ProcessView>::new();
                    for fd in &references {
                        if let Some(owner) = owners_by_key
                            .get(&(fd.node_name.as_str(), fd.process_key.as_str()))
                            .copied()
                            .flatten()
                        {
                            owners.insert(c.process_id(owner), owner);
                        }
                    }
                    let process_ids = owners.keys().cloned().collect::<Vec<_>>();
                    let pods = owners
                        .values()
                        .filter_map(|process| process.pod_uid.as_deref())
                        .collect::<Vec<_>>();
                    if !self.matches(&node, &pods, &process_ids) {
                        continue;
                    }
                    let owner_pods = owners.values().filter_map(|process| {
                        let uid = process.pod_uid.as_deref()?;
                        Some((uid, json!({
                            "pod_uid": uid, "name": process.pod_name,
                            "namespace": process.pod_namespace
                        })))
                    }).collect::<BTreeMap<_, _>>();
                    let descriptors = references.iter().map(|fd| json!({
                        "process_key": fd.process_key, "host_pid": fd.host_pid,
                        "fd": fd.fd, "file_address": fd.file_address
                    })).collect::<Vec<_>>();
                    let mut item = row(
                        c,
                        "socket_reference",
                        &node,
                        evidence_id("socket_reference", Some(c.node_id(&node)), &address),
                        json!(address),
                        json!({
                            "reference_source": "kernel_fds", "socket_address": address,
                            "socket_record_missing": true, "reference_count": references.len(),
                            "descriptors": descriptors
                        }),
                    );
                    item["peer"] = Value::Null;
                    item["scope"] = json!("unknown");
                    item["unknown_reason"] = json!("socket_record_missing");
                    item["observed"]["unknown_reason"] = json!("socket_record_missing");
                    item["state"] = json!("socket_record_missing");
                    item["owner_process_ids"] = json!(process_ids);
                    item["pod_uids"] = json!(pods.into_iter().collect::<BTreeSet<_>>());
                    item["owner_pods"] = json!(owner_pods.into_values().collect::<Vec<_>>());
                    if include_details {
                        item["owner_labels"] = json!(owners.values().map(|process| {
                            format!("{} / PID {}", process.comm, process.host_pid)
                        }).collect::<Vec<_>>());
                    }
                    rows.push(item);
                }
            } else {
                features.insert("socket_reference".into(), json!({
                    "available": false, "reasons": ["kernel_fds_read_failed"]
                }));
            }
        }
        if wants("session") {
            let filter = all();
            let buffers = c.reader.sessions(&filter)?;
            let requests = c.reader.requests(&filter)?;
            for t in buffers.into_iter().chain(requests) {
                let node = &t.node_name;
                let owner = t
                    .process_key
                    .as_deref()
                    .and_then(|key| {
                        self.processes
                            .iter()
                            .find(|p| &p.node_name == node && p.process_key == key)
                    });
                let owners = owner.map(|p| c.process_id(p)).into_iter().collect::<Vec<_>>();
                let pods = t.pod_uid.as_deref().into_iter().collect::<Vec<_>>();
                if !self.matches(node, &pods, &owners) {
                    continue;
                }
                let mut item = row(
                    c,
                    "session",
                    node,
                    evidence_id("session", None, &t.session_id),
                    json!(t.session_id),
                    json!({
                        "protocol": t.protocol, "direction": t.direction, "source_kind": t.source_kind,
                        "host_pid": t.host_pid, "fd": t.fd, "byte_length": t.byte_length,
                        "method_or_status": t.method_or_status, "host_header": t.host_header,
                        "peer_pod_uid": t.peer_pod_uid, "pod_name": t.pod_name
                    }),
                );
                item["local"] = json!(t.local_endpoint);
                self.set_peer(
                    &mut item,
                    t.remote_endpoint.as_deref().and_then(Peer::from_saved),
                    json!(t.remote_endpoint),
                );
                item["owner_process_ids"] = json!(owners);
                item["owner_labels"] = json!(owner
                    .map(|p| format!("{} / PID {}", p.comm, p.host_pid))
                    .into_iter()
                    .collect::<Vec<_>>());
                if include_details {
                    item["observed"]["preview_utf8"] = json!(t.preview_utf8);
                    item["observed"]["socket_address"] = json!(t.sock_address);
                }
                rows.push(item);
            }
        }
        if wants("control_socket") {
            let controls = c.reader.control_sockets(&all())?;
            features.insert(
                "control_socket".into(),
                json!({
                    "available": controls.feature_status != "unavailable",
                    "status": controls.feature_status, "reasons": controls.reasons
                }),
            );
            for conn in controls.connections {
                let node = &conn.scope.node_name;
                let pods = conn
                    .holders
                    .iter()
                    .filter_map(|h| h.pod_uid.as_deref())
                    .collect::<Vec<_>>();
                let owners = conn
                    .holders
                    .iter()
                    .filter_map(|h| {
                        self.processes
                            .iter()
                            .find(|p| {
                                &p.node_name == node
                                    && (p.process_key == h.process_key
                                        || p.process_key
                                            .strip_prefix(c.node_id(node))
                                            .and_then(|tail| tail.strip_prefix(':'))
                                            == Some(h.process_key.as_str()))
                            })
                            .map(|p| c.process_id(p))
                    })
                    .collect::<Vec<_>>();
                if !self.matches(node, &pods, &owners) {
                    continue;
                }
                let mut item = row(
                    c,
                    "control_socket",
                    node,
                    evidence_id("control_socket", Some(c.node_id(node)), &conn.id),
                    json!(conn.id),
                    json!({
                        "paths": conn.candidate_paths, "holders": conn.holders,
                        "facts": conn.facts, "reasons": conn.reasons,
                        "calls": controls.calls.iter().filter(|call| call.connection_id == conn.id)
                            .map(|call| json!({"id": call.id, "method": call.method, "status": call.status,
                                "grpc_status": call.grpc_status, "exit_code": call.exit_code}))
                            .collect::<Vec<_>>()
                    }),
                );
                item["state"] = json!(conn.status);
                item["owner_process_ids"] = json!(owners);
                rows.push(item);
            }
        }
        if wants("pod_relation") && self.process.is_none() {
            for t in c.reader.between(&all())?.relations {
                let src = t.src_node.as_deref();
                let dst = t.dst_node.as_deref();
                let source_matches = self
                    .filters
                    .node
                    .as_ref()
                    .is_none_or(|_| src.is_some_and(|node| c.matches_node(self.filters, node)))
                    && self
                        .filters
                        .pod_uid
                        .as_deref()
                        .is_none_or(|uid| t.src_pod_uid.as_deref() == Some(uid));
                let destination_matches = self
                    .filters
                    .node
                    .as_ref()
                    .is_none_or(|_| dst.is_some_and(|node| c.matches_node(self.filters, node)))
                    && self
                        .filters
                        .pod_uid
                        .as_deref()
                        .is_none_or(|uid| t.dst_pod_uid.as_deref() == Some(uid));
                if !source_matches && !destination_matches {
                    continue;
                }
                let node = src.or(dst).unwrap_or("");
                let mut item = row(
                    c,
                    "pod_relation",
                    node,
                    evidence_id("pod_relation", Some(c.node_id(node)), &t.relation_id),
                    json!(t.relation_id),
                    json!({
                        "relation_kind": t.relation_kind, "tier": t.tier, "flow_category": t.flow_category,
                        "source_node": src, "destination_node": dst,
                        "source_pod_uid": t.src_pod_uid, "destination_pod_uid": t.dst_pod_uid
                    }),
                );
                item["local"] = json!(t.src_endpoint);
                self.set_peer(
                    &mut item,
                    t.dst_endpoint.as_deref().and_then(Peer::from_saved),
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

fn destination_nat_peer(
    original: Option<Peer>,
    reply_source: Option<Peer>,
    status_bits: Option<i64>,
) -> Option<Peer> {
    let original = original?;
    let reply_source = reply_source?;
    let translated = IPS_DST_NAT | IPS_DST_NAT_DONE;
    (status_bits? & translated == translated && original.ip != reply_source.ip)
        .then_some(reply_source)
}

fn external_candidates(rows: &[Value]) -> Value {
    let mut ips = BTreeSet::new();
    let mut socket_count = 0;
    let mut conntrack_count = 0;
    for row in rows.iter().filter(|row| row["scope"] == "external_candidate") {
        let Some(address) = row["peer"]["address"].as_str() else {
            continue;
        };
        match row["kind"].as_str() {
            Some("socket") => socket_count += 1,
            Some("conntrack") => conntrack_count += 1,
            _ => continue,
        }
        ips.insert(address);
    }
    json!({ "ip_count": ips.len(), "socket_count": socket_count, "conntrack_count": conntrack_count })
}

pub fn summary(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (rows, features) = Network::new(c, f)?.rows(None, false)?;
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
    let mut tcp_states = BTreeMap::new();
    let no_owner = [Value::Null];
    for entry in &rows {
        let kind = entry["kind"].as_str().unwrap();
        *counts.entry(kind).or_default() += 1;
        if kind != "socket" {
            continue;
        }
        if is_tcp_socket(entry) {
            tcp_socket_count += 1;
            let state = entry["state"]
                .as_str()
                .map(str::trim)
                .filter(|state| !state.is_empty())
                .unwrap_or("UNKNOWN");
            *tcp_states.entry(state).or_insert(0usize) += 1;
        }
        if let Some(group) = entry["socket_group"].as_str() {
            *socket_groups.entry(group).or_default() += 1;
            continue;
        }
        let scope = entry["scope"]
            .as_str()
            .expect("sockets outside ordinary peerless groups have a classified scope");
        *scope_counts.entry(scope).or_default() += 1;
        let owners = entry["owner_pods"]
            .as_array()
            .filter(|r| !r.is_empty())
            .map(Vec::as_slice)
            .unwrap_or(&no_owner);
        for owner in owners {
            let key = (entry["node_id"].as_str(), owner["pod_uid"].as_str());
            let (_, scopes) = pods.entry(key).or_insert_with(|| (json!({
                "node": entry["node_id"], "node_name": entry["node_name"], "pod_uid": owner["pod_uid"],
                "name": owner["name"], "namespace": owner["namespace"]
            }), empty_scopes()));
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
    Ok(
        json!({"counts": counts, "features": features, "tcp_socket_count": tcp_socket_count, "tcp_states": tcp_states,
        "socket_peer_count": scope_counts.values().sum::<usize>() - scope_counts["unknown"],
        "socket_scopes": scope_counts, "socket_groups": socket_groups, "socket_pods": pods,
        "external_candidates": external_candidates(&rows)}),
    )
}

fn network_pair(pair: &PodDiffPair, evidence: &pod_diff_evidence::Index, signatures: &pod_diff_evidence::Signatures) -> Value {
    let baseline_only = pair.network_diffs.iter().filter(|item| item.side == "left_only").count();
    let target_only = pair.network_diffs.iter().filter(|item| item.side == "right_only").count();
    let diffs: Vec<_> = pair.network_diffs.iter().map(|item| json!({
        "side": item.side, "kind": item.kind, "summary": item.summary,
        "evidence": evidence.resolve(signatures, pair, item),
    })).collect();
    json!({
        "workload_stem": pair.workload_stem,
        "baseline": pair.baseline,
        "target": pair.target,
        "baseline_only": baseline_only,
        "target_only": target_only,
        "network_diffs": diffs,
    })
}

fn select_pod_profile<'a>(
    profiles: &'a [PodDiffProfile],
    uid: &str,
    node: Option<&str>,
) -> Result<&'a PodDiffProfile, ApiError> {
    let mut matches = profiles.iter().filter(|profile| {
        profile.pod_ref.pod_uid == uid && node.is_none_or(|node| profile.pod_ref.node_name == node)
    });
    let first = matches.next().ok_or(ApiError::Invalid)?;
    let Some(second) = matches.next() else {
        return Ok(first);
    };
    if node.is_some() {
        return Err(ApiError::Invalid);
    }

    // Older links contain only a UID. Resolve it only when one observation has live evidence.
    let mut live = [first, second].into_iter().chain(matches).filter(|profile| {
        let state = profile.pod_ref.state.to_ascii_lowercase();
        !["dead", "exit", "terminat", "delet", "failed"]
            .iter()
            .any(|word| state.contains(word))
            && (matches!(state.as_str(), "active" | "target")
                || profile.live_proc_count > 0
                || profile.target_dump_count > 0)
    });
    match (live.next(), live.next()) {
        (Some(profile), None) => Ok(profile),
        _ => Err(ApiError::Invalid),
    }
}

pub fn pod_diff(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let profiles = c.reader.read_pod_diff_profiles(None, None)?;
    let pods: Vec<Value> = profiles.iter().map(|profile| {
        let mut kinds = BTreeMap::<&str, usize>::new();
        for signature in &profile.network_sigs {
            *kinds.entry(&signature.kind).or_default() += 1;
        }
        json!({
            "pod_uid": profile.pod_ref.pod_uid,
            "pod_name": profile.pod_ref.pod_name,
            "pod_namespace": profile.pod_ref.pod_namespace,
            "node_name": profile.pod_ref.node_name,
            "state": profile.pod_ref.state,
            "workload_stem": profile.workload_stem,
            "network_count": profile.network_sigs.len(),
            "network_kinds": kinds,
        })
    }).collect();
    if profiles.is_empty() {
        return Ok(json!({"available": false, "pods": pods, "pairs": [], "mode": "unavailable"}));
    }
    let (profiles, node) = match (&f.baseline_pod_uid, &f.target_pod_uid) {
        (Some(left), Some(right)) if left != right => {
            let baseline = select_pod_profile(&profiles, left, f.baseline_node.as_deref())?;
            let target = select_pod_profile(&profiles, right, f.target_node.as_deref())?;
            (vec![baseline.clone(), target.clone()], None)
        }
        (None, None) if f.baseline_node.is_none() && f.target_node.is_none() => {
            (profiles, f.node.clone())
        }
        _ => return Err(ApiError::Invalid),
    };
    let signatures = profiles.iter().map(|profile| (
        (profile.pod_ref.node_name.clone(), profile.pod_ref.pod_uid.clone()),
        profile.network_sigs.clone(),
    )).collect();
    let view = diff_from_profiles(profiles, &DiffOptions {
        left: f.baseline_pod_uid.clone(),
        right: f.target_pod_uid.clone(),
        namespace: None,
        node,
    })?;
    let evidence = pod_diff_evidence::Index::load(c, &view.pairs);
    let pairs: Vec<Value> = view.pairs.iter().map(|pair| network_pair(pair, &evidence, &signatures)).collect();
    Ok(json!({
        "available": true,
        "pods": pods,
        "pairs": pairs,
        "mode": view.mode,
        "unmatched_groups": view.unmatched_groups,
    }))
}

fn is_recovered_cri_call(method: Option<&str>, status: &str) -> bool {
    if !matches!(status, "complete" | "partial") {
        return false;
    }
    let Some((service, method)) = method
        .and_then(|path| path.strip_prefix('/'))
        .and_then(|path| path.split_once('/'))
    else {
        return false;
    };
    matches!(
        service,
        "runtime.v1.RuntimeService" | "runtime.v1.ImageService"
    )
        && !method.is_empty()
        && method.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub fn control_calls(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (connections, features) = Network::new(c, f)?.rows(Some("control_socket"), false)?;
    let controls = c.reader.control_sockets(&all())?;
    let by_id: HashMap<&str, &Value> = connections
        .iter()
        .filter_map(|row| Some((row["source_record_id"].as_str()?, row)))
        .collect();
    let pods = c.pods()?;
    let mut calls = Vec::new();
    let mut complete = 0;
    let mut partial = 0;
    for call in controls.calls {
        if !is_recovered_cri_call(call.method.as_deref(), &call.status) {
            continue;
        }
        let Some(connection) = by_id.get(call.connection_id.as_str()) else {
            continue;
        };
        let node = connection["node_name"].as_str().unwrap_or_default();
        let path = connection["observed"]["paths"]
            .as_array()
            .and_then(|paths| paths.iter().find_map(Value::as_str));
        let target_name = call.target_pod.as_deref().and_then(|uid| {
            pods.iter()
                .find(|pod| pod.pod_uid == uid)
                .and_then(|pod| pod.pod_name.as_deref())
        });
        complete += usize::from(call.status == "complete");
        partial += usize::from(call.status == "partial");
        calls.push(json!({
            "id": call.id,
            "connection_id": call.connection_id,
            "node_name": node,
            "method": call.method,
            "status": call.status,
            "grpc_status": call.grpc_status,
            "exit_code": call.exit_code,
            "stream_id": call.stream_id,
            "unix_path": path,
            "evidence_ids": call.evidence_ids,
            "target_pod": call.target_pod,
            "target_pod_name": target_name,
        }));
    }
    let mut page = f.page(calls);
    page["connection_count"] = json!(connections.len());
    page["complete_count"] = json!(complete);
    page["partial_count"] = json!(partial);
    page["feature_status"] = features["control_socket"]["status"].clone();
    Ok(page)
}

pub fn peers(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    let (rows, _) = Network::new(c, f)?.rows(Some("socket"), false)?;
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
                    "peer_id": peer.id(), "ip": address, "port": peer.port, "scope": r["scope"],
                    "id": peer.id(), "address": address, "peer_service_kind": r["peer_service"]["kind"]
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

struct SocketQueue {
    bytes: [Option<u64>; 3],
    recovered: Option<u64>,
    payload_status: Option<String>,
}

type SavedSocketQueues = HashMap<(String, Option<i64>), Option<SocketQueue>>;

fn read_socket_queues(
    conn: &Connection,
    caps: &DbCapabilities,
) -> anyhow::Result<SavedSocketQueues> {
    let table = "kernel_socket_states";
    let mut saved = HashMap::new();
    if !["sock_address", "netns_inum", "protocol"]
        .iter()
        .all(|name| caps.has_col(table, name))
    {
        return Ok(saved);
    }

    let column = |name: &'static str| {
        if caps.has_col(table, name) {
            name
        } else {
            "NULL"
        }
    };
    let [rx, tx, ack] = QUEUE_FIELDS.map(column);
    if [rx, tx, ack] == ["NULL"; 3] {
        return Ok(saved);
    }
    let recovered = column("payload_recovered_bytes");
    let status = column("payload_status");
    let state = column("state");
    let mut stmt = conn.prepare(&format!(
        "SELECT sock_address, netns_inum, {rx}, {tx}, {ack}, {recovered}, {status}, {state}
           FROM kernel_socket_states
          WHERE protocol = 'TCP' COLLATE NOCASE AND sock_address IS NOT NULL
            AND COALESCE({rx}, {tx}, {ack}) IS NOT NULL"
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let bytes = |index| row.get::<_, Option<u32>>(index).map(|v| v.map(u64::from));
        let key = (row.get(0)?, row.get(1)?);
        let state: Option<String> = row.get(7)?;
        let queue = if is_listening(state.as_deref()) {
            None
        } else {
            Some(SocketQueue {
                bytes: [bytes(2)?, bytes(3)?, bytes(4)?],
                recovered: row.get(5)?,
                payload_status: row.get(6)?,
            })
        };
        // A socket address within a node and namespace must resolve to a single saved state.
        saved
            .entry(key)
            .and_modify(|value| *value = None)
            .or_insert(queue);
    }
    Ok(saved)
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

pub fn tcp_queues(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    if f.socket_evidence_id
        .as_deref()
        .is_some_and(|id| !id.starts_with("socket_"))
    {
        return Err(ApiError::Invalid);
    }
    let reader = &c.reader;
    let cluster = !reader.sub_nodes.is_empty();
    let sources = if cluster {
        reader
            .sub_nodes
            .iter()
            .map(|node| (Some(node.node_id.as_str()), &node.conn, &node.caps))
            .collect()
    } else {
        vec![(None, &reader.conn, &reader.caps)]
    };
    let by_node = sources
        .into_iter()
        .map(|(node, conn, caps)| Ok((node, read_socket_queues(conn, caps)?)))
        .collect::<anyhow::Result<HashMap<_, _>>>()?;

    let mut total_bytes = [None; 3];
    let mut items = Vec::new();
    if by_node.values().any(|saved| !saved.is_empty()) {
        let network = Network::new(c, f)?;
        let (rows, _) = network.rows(Some("socket"), true)?;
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
            let node = if cluster {
                row["node_id"].as_str()
            } else {
                None
            };
            let Some(address) = row["observed"]["socket_address"].as_str() else {
                continue;
            };
            let key = (address.to_owned(), row["observed"]["netns"].as_i64());
            let Some(queue) = by_node
                .get(&node)
                .and_then(|saved| saved.get(&key))
                .and_then(Option::as_ref)
            else {
                continue;
            };
            for (total, value) in total_bytes.iter_mut().zip(queue.bytes) {
                if let Some(value) = value {
                    *total = Some(total.unwrap_or_default() + value);
                }
            }
            let mut values = queue_bytes_json(queue.bytes);
            values["payload_recovered_bytes"] = json!(queue.recovered);
            values["payload_status"] = json!(queue.payload_status);
            row["queue"] = values;
            expose_evidence(&mut row);
            items.push(row);
        }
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
    let implied_kind = id.and_then(kind_from_evidence_id);
    let kind = f.kind.as_deref().or(implied_kind);
    let tcp_only = f.protocol.is_some();
    if (tcp_only || f.socket_group.is_some()) && kind != Some("socket") {
        return Err(ApiError::Invalid);
    }
    let network = Network::new(c, f)?;
    let (mut rows, features) = network.rows(kind, id.is_some() || tcp_only)?;
    if tcp_only {
        rows.retain(is_tcp_socket);
    }
    if let Some(id) = id {
        let mut item = rows
            .into_iter()
            .find(|r| r["id"] == id)
            .ok_or(ApiError::Missing)?;
        if item["kind"] == "session" {
            if let (Some(address), Some(pid)) = (
                item["observed"]["socket_address"].as_str(),
                item["observed"]["host_pid"].as_i64(),
            ) {
                let mut matching = c.network_records()?.sockets.iter().filter(|socket| {
                    socket.sock_address == address
                        && socket.owner_pids.contains(&pid)
                        && item["node_id"].as_str() == Some(c.node_id(&socket.node_name))
                });
                if let (Some(socket), None) = (matching.next(), matching.next()) {
                    item["observed"]["socket_evidence_id"] = json!(socket_evidence_id(c, socket));
                }
            }
        }
        item["related_indicator_ids"] = json!(ioc_reader::indicators_for_evidence(c, id)?);
        expose_evidence(&mut item);
        return Ok(item);
    }
    if let Some(peer_id) = f.peer_id.as_deref() {
        // ARP records have no port. An exact socket endpoint supplies the IP and
        // node for this address-only match, without attributing the ARP entry to a socket.
        let arp_sources = if kind.is_none_or(|k| k == "arp") {
            network
                .rows(Some("socket"), false)?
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
            } else if r["peer_id"] == peer_id || r["original_peer_id"] == peer_id {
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
    fn recovered_cri_calls_require_a_cri_method_and_decodable_status() {
        let runtime = Some("/runtime.v1.RuntimeService/Status");
        assert!(is_recovered_cri_call(runtime, "complete"));
        assert!(is_recovered_cri_call(runtime, "partial"));
        assert!(is_recovered_cri_call(
            Some("/runtime.v1.ImageService/ListImages"),
            "partial"
        ));
        assert!(!is_recovered_cri_call(runtime, "unsupported"));
        assert!(!is_recovered_cri_call(None, "partial"));
        assert!(!is_recovered_cri_call(
            Some("/grpc.health.v1.Health/Check"),
            "partial"
        ));
        assert!(!is_recovered_cri_call(
            Some("/runtime.v1.RuntimeService/"),
            "partial"
        ));
        assert!(!is_recovered_cri_call(
            Some("/runtime.v1.RuntimeService/Status/other"),
            "partial"
        ));
    }

    #[test]
    fn pod_ip_outside_configured_cluster_cidr_cannot_mark_peer_as_cluster() {
        let cidr = ["10.42.0.0/24".parse().unwrap()];
        assert!(trusted_pod_ip("10.42.0.62".parse().unwrap(), &cidr));
        assert!(!trusted_pod_ip("172.30.250.2".parse().unwrap(), &cidr));
        assert!(trusted_pod_ip("172.30.250.2".parse().unwrap(), &[]));
    }

    #[test]
    fn every_non_cluster_peer_ip_is_an_external_candidate() {
        let pod_ips = BTreeSet::from(["10.42.0.63".parse().unwrap()]);
        let service_ips = BTreeSet::from(["10.43.0.1".parse().unwrap()]);
        let cluster_cidr = ["10.42.0.0/24".parse().unwrap()];
        let scope = |ip| peer_scope(ip, &pod_ips, &service_ips, &cluster_cidr);
        assert_eq!(scope("127.0.0.1".parse().unwrap()), "loop");
        assert_eq!(scope("10.42.0.63".parse().unwrap()), "cluster");
        assert_eq!(scope("10.42.0.64".parse().unwrap()), "cluster");
        assert_eq!(scope("10.43.0.1".parse().unwrap()), "cluster");
        assert_eq!(scope("172.30.250.2".parse().unwrap()), "external_candidate");
        assert_eq!(scope("172.66.147.243".parse().unwrap()), "external_candidate");
        assert_eq!(scope("169.254.1.2".parse().unwrap()), "external_candidate");
    }

    #[test]
    fn conntrack_peer_requires_applied_destination_translation() {
        let peer = |address| Peer::from_parts(Some(address), Some(53));
        let service = peer("10.96.0.2");
        let pod = peer("10.244.0.3");
        let public = peer("8.8.8.8");
        let private = peer("172.30.250.2");
        let another_public = peer("1.1.1.1");
        let flags = IPS_DST_NAT | IPS_DST_NAT_DONE;
        assert!(destination_nat_peer(service, public, Some(flags)) == public);
        assert!(destination_nat_peer(service, private, Some(flags)) == private);
        assert!(destination_nat_peer(service, pod, Some(flags)) == pod);
        assert!(destination_nat_peer(public, another_public, Some(flags)) == another_public);
        assert!(destination_nat_peer(public, public, Some(flags)).is_none());
        assert!(destination_nat_peer(service, public, Some(IPS_DST_NAT)).is_none());
        assert!(destination_nat_peer(service, public, Some(1 << 4)).is_none());
        assert!(destination_nat_peer(service, public, None).is_none());
    }

    #[test]
    fn external_candidate_ips_are_distinct_across_records_and_ports() {
        let record = |kind, scope, address, port| {
            json!({"kind": kind, "scope": scope, "peer": {"address": address, "port": port}})
        };
        let rows = [
            record("socket", "external_candidate", "1.1.1.1", 53),
            record("socket", "external_candidate", "1.1.1.1", 443),
            record("conntrack", "external_candidate", "1.1.1.1", 53),
            record("conntrack", "external_candidate", "8.8.8.8", 53),
            record("timewait", "external_candidate", "4.2.2.2", 443),
            record("conntrack", "cluster", "10.0.0.1", 443),
        ];
        assert_eq!(
            external_candidates(&rows),
            json!({"ip_count": 2, "socket_count": 2, "conntrack_count": 2})
        );
    }

    #[test]
    fn socket_groups_separate_local_and_listening_sockets_from_ip_peers() {
        assert_eq!(socket_group("AF_UNIX", Some("ESTABLISHED"), false), Some("unix"));
        assert_eq!(socket_group("AF_NETLINK", Some("CLOSE"), false), Some("netlink"));
        assert_eq!(socket_group("TCP", Some("LISTEN"), false), Some("tcp_listen"));
        assert_eq!(socket_group("TCP", Some("LISTEN"), true), Some("tcp_listen"));
        assert_eq!(socket_group("TCP", Some("ESTABLISHED"), false), Some("no_peer"));
        assert_eq!(socket_group("UDP", Some("CLOSE"), false), Some("no_peer"));
        assert_eq!(socket_group("TCP", Some("ESTABLISHED"), true), None);
        assert_eq!(socket_group("UDP", Some("CLOSE"), true), None);
    }

    #[test]
    fn unknown_scope_requires_a_broken_or_missing_remote_ip_on_an_ip_connection() {
        let reason = |protocol, state, address, port| {
            unknown_socket_reason(
                protocol,
                state,
                address,
                port,
                Peer::from_parts(address, port),
            )
        };
        assert_eq!(reason("TCP", Some("ESTABLISHED"), None, None), Some("missing_peer_ip"));
        assert_eq!(reason("TCP", Some("ESTABLISHED"), Some("0.0.0.0"), None), Some("missing_peer_ip"));
        assert_eq!(reason("TCP", Some("LISTEN"), None, None), None);
        assert_eq!(reason("TCP", Some("CLOSE"), None, None), None);
        assert_eq!(reason("UDP", Some("CLOSE"), None, None), None);
        assert_eq!(reason("UDP", Some("CLOSE"), None, Some(53)), Some("missing_peer_ip"));
        assert_eq!(reason("TCP", Some("LISTEN"), Some("broken-ip"), None), Some("invalid_peer_ip"));
        assert_eq!(reason("OTHER", Some("ESTABLISHED"), None, None), None);
        assert_eq!(reason("OTHER", Some("ESTABLISHED"), Some("broken-ip"), None), None);
        assert_eq!(reason("AF_UNIX", Some("ESTABLISHED"), Some("broken-ip"), None), None);
        assert_eq!(reason("TCP", Some("ESTABLISHED"), Some("8.8.8.8"), Some(70000)), None);
        assert_eq!(Peer::from_parts(Some("8.8.8.8"), Some(70000)).unwrap().port, None);
        assert_eq!(Peer::from_saved("8.8.8.8:70000").unwrap().port, None);
        assert_eq!(Peer::from_saved("8.8.8.8:broken").unwrap().ip,
            "8.8.8.8".parse::<IpAddr>().unwrap());
        assert_eq!(Peer::from_saved("[2001:4860:4860::8888]:70000").unwrap().port, None);
        assert_eq!(Peer::from_saved("2001:db8::1:abcd").unwrap().ip,
            "2001:db8::1:abcd".parse::<IpAddr>().unwrap());
        assert_eq!(Peer::from_saved("::ffff:8.8.8.8").unwrap().ip,
            "8.8.8.8".parse::<IpAddr>().unwrap());
    }

    #[test]
    fn fd_socket_references_require_a_missing_same_node_socket_record() {
        let fd = |node: &str, address: Option<&str>, kind: &str, number: i64| FdView {
            node_name: node.into(), process_key: "process".into(), host_pid: 42,
            fd: number, kind: Some(kind.into()), path: None, unlinked: None,
            file_address: format!("file-{number}"), sk_address: address.map(str::to_owned),
        };
        let socket = SocketView {
            node_name: "node-a".into(), socket_id: Some(1), sock_address: "0x100".into(),
            protocol: "TCP".into(), state: Some("ESTABLISHED".into()), netns_inum: None,
            src_ip: None, src_port: None, dst_ip: None, dst_port: None, unix_path: None,
            owner_pids: vec![42], payload_recovered_bytes: None, payload_preview: None,
        };
        let references = [
            fd("node-a", Some("0x100"), "socket", 1),
            fd("node-b", Some("0x100"), "socket", 2),
            fd("node-b", Some("0x100"), "socket", 3),
            fd("node-a", Some("0x200"), "socket", 4),
            fd("node-a", Some("0x300"), "file", 5),
            fd("node-a", None, "socket", 6),
        ];
        let missing = unmatched_socket_references(&references, &[socket]);
        assert_eq!(missing.len(), 2);
        assert_eq!(missing[&("node-a".into(), "0x200".into())].len(), 1);
        assert_eq!(missing[&("node-b".into(), "0x100".into())].len(), 2);
        assert_eq!(kind_from_evidence_id("socket_reference_abc"), Some("socket_reference"));
        assert_eq!(kind_from_evidence_id("socket_abc"), Some("socket"));
    }

    #[test]
    fn tcp_queues_keep_zero_exclude_non_tcp_and_tolerate_older_schema() -> anyhow::Result<()> {
        let conn = Connection::open_in_memory()?;
        assert!(read_socket_queues(&conn, &DbCapabilities::inspect(&conn)?)?.is_empty());
        conn.execute_batch(
            "CREATE TABLE kernel_socket_states (
                sock_address TEXT, netns_inum INTEGER, protocol TEXT, receive_unread_bytes INTEGER
             );
             INSERT INTO kernel_socket_states VALUES ('a', 1, 'TCP', 0), ('a', 2, 'TCP', 6),
                ('b', 1, 'TCP', NULL), ('c', 1, 'UDP', 7), ('d', 1, 'TCP', 8), ('d', 1, 'TCP', 9);",
        )?;
        let saved = read_socket_queues(&conn, &DbCapabilities::inspect(&conn)?)?;
        assert_eq!(saved.len(), 3);
        assert_eq!(
            saved[&("a".into(), Some(1))].as_ref().unwrap().bytes,
            [Some(0), None, None]
        );
        assert_eq!(
            saved[&("a".into(), Some(2))].as_ref().unwrap().bytes,
            [Some(6), None, None]
        );
        assert!(saved[&("d".into(), Some(1))].is_none());

        conn.execute_batch(
            "ALTER TABLE kernel_socket_states ADD COLUMN state TEXT;
             INSERT INTO kernel_socket_states VALUES ('listener', 1, 'TCP', 2000000000, 'listen'),
                ('conflict', 1, 'TCP', 15, 'ESTABLISHED'), ('conflict', 1, 'TCP', 500, 'LISTEN');",
        )?;
        let saved = read_socket_queues(&conn, &DbCapabilities::inspect(&conn)?)?;
        assert!(saved[&("listener".into(), Some(1))].is_none());
        assert!(saved[&("conflict".into(), Some(1))].is_none());
        assert_eq!(saved[&("a".into(), Some(1))].as_ref().unwrap().bytes[0], Some(0));
        Ok(())
    }

    #[test]
    fn peer_identity_keeps_ports_and_normalizes_addresses() {
        let https = Peer::from_parts(Some("1.1.1.1"), Some(443)).unwrap();
        assert_ne!(
            https.id(),
            Peer::from_parts(Some("1.1.1.1"), Some(53)).unwrap().id()
        );
        assert_ne!(
            https.id(),
            Peer::from_parts(Some("1.1.1.1"), None).unwrap().id()
        );
        assert_eq!(
            https.id(),
            Peer::from_saved("[::ffff:1.1.1.1]:443").unwrap().id()
        );
        assert!(Peer::from_saved("2001:db8::1:443").is_none());
        assert_eq!(
            Peer::from_saved("[2001:db8::1]:443").unwrap().port,
            Some(443)
        );
    }
}
