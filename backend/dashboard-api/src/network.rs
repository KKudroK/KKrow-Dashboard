use crate::{
    ioc_reader,
    repository::{all, find_process, id, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage::reader::{NetView, ProcessView};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    net::{IpAddr, SocketAddr},
};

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

pub fn evidence_id(kind: &str, node: Option<&str>, key: impl serde::Serialize) -> String {
    id(kind, (node, key))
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

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Peer {
    ip: IpAddr,
    port: Option<u16>,
}

impl Peer {
    fn from_parts(address: Option<&str>, port: Option<i64>) -> Option<Self> {
        let ip = address?.parse::<IpAddr>().ok()?.to_canonical();
        let port = port.map(u16::try_from).transpose().ok()?;
        (!ip.is_unspecified()).then_some(Self { ip, port })
    }

    fn from_saved(value: &str) -> Option<Self> {
        if let Ok(socket) = value.parse::<SocketAddr>() {
            return Self::from_parts(Some(&socket.ip().to_string()), Some(socket.port().into()));
        }
        let address_only = Self::from_parts(Some(value), None);
        let legacy_endpoint = value.rsplit_once(':').and_then(|(host, port)| {
            Self::from_parts(Some(host), Some(i64::from(port.parse::<u16>().ok()?)))
        });
        match (address_only, legacy_endpoint) {
            // A legacy IPv6 string without brackets may describe either an IP or an IP and port.
            (Some(_), Some(_)) => None,
            (a, b) => a.or(b),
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
    processes: Vec<ProcessView>,
    pod_ips: BTreeSet<String>,
}

impl<'a, 'config> Network<'a, 'config> {
    fn new(catalog: &'a Catalog<'config>, filters: &'a Filters) -> Result<Self, ApiError> {
        let process = filters
            .process_id
            .as_deref()
            .map(|id| find_process(catalog, id))
            .transpose()?;
        let processes = catalog.reader.processes(&all())?;
        let pod_ips = catalog
            .reader
            .pods(&all())?
            .into_iter()
            .filter_map(|p| p.pod_ip)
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

    fn scope(&self, address: &str) -> &'static str {
        let Ok(ip) = address.parse::<IpAddr>() else {
            return "unknown";
        };
        if ip.is_loopback() {
            "loop"
        } else if self.pod_ips.contains(address)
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
            row["scope"] = json!(self.scope(&address));
        } else {
            row["peer"] = raw;
        }
    }

    fn rows(&self, kind: Option<&str>, include_fds: bool) -> Result<(Vec<Value>, Value), ApiError> {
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
            } = c.reader.net(&all())?;
            if wants("socket") {
                let mut by_pid = HashMap::<(&str, i64), Vec<&ProcessView>>::new();
                for process in &self.processes {
                    by_pid
                        .entry((&process.node_name, process.host_pid))
                        .or_default()
                        .push(process);
                }
                let fds = if include_fds && !sockets.is_empty() {
                    c.reader.fds(&all())?
                } else {
                    vec![]
                };
                let mut by_socket = HashMap::<(&str, &str), Vec<_>>::new();
                for fd in &fds {
                    if let Some(address) = fd.sk_address.as_deref() {
                        by_socket
                            .entry((&fd.node_name, address))
                            .or_default()
                            .push(fd);
                    }
                }
                for socket in sockets {
                    let node = socket.node_name.as_str();
                    let owners = socket
                        .owner_pids
                        .iter()
                        .filter_map(|pid| by_pid.get(&(node, *pid)))
                        .filter_map(|items| match items.as_slice() {
                            [p] => Some(*p),
                            _ => None,
                        })
                        .collect::<Vec<_>>();
                    let pods = owners
                        .iter()
                        .filter_map(|p| p.pod_uid.as_deref())
                        .collect::<Vec<_>>();
                    let process_ids = owners.iter().map(|p| c.process_id(p)).collect::<Vec<_>>();
                    if !self.matches(node, &pods, &process_ids) {
                        continue;
                    }
                    let key = socket.socket_id.map_or_else(
                        || {
                            evidence_id(
                                "socket_local",
                                Some(c.node_id(node)),
                                (&socket.sock_address, socket.netns_inum),
                            )
                        },
                        |id| evidence_id("socket", None, id),
                    );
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
                        key,
                        json!(socket.socket_id),
                        json!({
                            "socket_address": socket.sock_address, "protocol": socket.protocol, "netns": socket.netns_inum,
                            "unix_path": socket.unix_path, "owner_pids": socket.owner_pids,
                            "descriptors": descriptors, "payload_recovered_bytes": socket.payload_recovered_bytes
                        }),
                    );
                    item["owner_process_ids"] = json!(process_ids);
                    item["pod_uids"] = json!(pods.into_iter().collect::<BTreeSet<_>>());
                    item["local"] = endpoint(socket.src_ip.as_deref(), socket.src_port);
                    self.set_peer(
                        &mut item,
                        Peer::from_parts(socket.dst_ip.as_deref(), socket.dst_port),
                        Value::Null,
                    );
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
                        "reply_source": endpoint(t.reply_src_ip.as_deref(), t.reply_src_port),
                        "reply_destination": endpoint(t.reply_dst_ip.as_deref(), t.reply_dst_port)
                    }),
                );
                item["local"] = endpoint(t.orig_src_ip.as_deref(), t.orig_src_port);
                self.set_peer(
                    &mut item,
                    Peer::from_parts(t.orig_dst_ip.as_deref(), t.orig_dst_port),
                    endpoint(t.orig_dst_ip.as_deref(), t.orig_dst_port),
                );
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
        if wants("session") {
            for t in c.reader.sessions(&all())? {
                let node = &t.node_name;
                let owners = t
                    .process_key
                    .as_deref()
                    .and_then(|key| {
                        self.processes
                            .iter()
                            .find(|p| &p.node_name == node && p.process_key == key)
                    })
                    .map(|p| vec![c.process_id(p)])
                    .unwrap_or_default();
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
                        "method_or_status": t.method_or_status, "peer_pod_uid": t.peer_pod_uid
                    }),
                );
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
                            .map(|call| json!({"id": call.id, "method": call.method, "status": call.status, "grpc_status": call.grpc_status}))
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
    let (rows, features) = Network::new(c, f)?.rows(None, false)?;
    let mut counts: BTreeMap<&str, usize> = KINDS.iter().map(|&kind| (kind, 0)).collect();
    for entry in &rows {
        *counts.entry(entry["kind"].as_str().unwrap()).or_default() += 1;
    }
    Ok(json!({"counts": counts, "features": features}))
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
        let (_, ids, pods) = groups.entry(peer).or_insert_with(|| {
            let address = peer.ip.to_string();
            (
                json!({
                    "peer_id": peer.id(), "ip": address, "port": peer.port, "scope": r["scope"],
                    "id": peer.id(), "address": address
                }),
                vec![],
                BTreeSet::new(),
            )
        });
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

pub fn evidence(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.scope.as_deref(), SCOPES)?;
    let implied_kind = id.and_then(|id| {
        KINDS.iter().copied().find(|kind| {
            id.strip_prefix(kind)
                .is_some_and(|tail| tail.starts_with('_'))
        })
    });
    let kind = f.kind.as_deref().or(implied_kind);
    let network = Network::new(c, f)?;
    let (mut rows, features) = network.rows(kind, id.is_some())?;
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
            } else if r["peer_id"] == peer_id {
                r["peer_match"] = json!("endpoint");
                true
            } else {
                false
            }
        });
    }
    rows.retain(|r| f.scope.as_deref().is_none_or(|scope| r["scope"] == scope));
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
