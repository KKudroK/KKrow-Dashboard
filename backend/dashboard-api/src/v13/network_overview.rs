use super::{network_config, Query};
use crate::{config::Config, routes::ApiError};
use rrudrok_storage_v13::{
    reader::{ConntrackView, PeerRelationView, PodView, SocketView},
    AnalysisReader, QueryFilter,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    net::{IpAddr, SocketAddr},
};

#[derive(Serialize)]
pub(super) struct NetworkConfig {
    pub service_ips: Vec<Value>,
    pub host_netns: Vec<(String, i64)>,
}

#[derive(Default, Serialize)]
pub(super) struct Overview {
    total: usize,
    with_peer: usize,
    unresolved_references: usize,
    scopes: BTreeMap<&'static str, usize>,
    groups: BTreeMap<&'static str, usize>,
    external_conntrack: Option<usize>,
    pod_name: Option<String>,
    process_name: Option<String>,
    process_count: Option<i64>,
    pods: Vec<Bucket>,
    peers: Vec<Bucket>,
}

#[derive(Default, Serialize)]
struct Bucket {
    label: String,
    scopes: BTreeMap<&'static str, usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    node: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pod: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    namespace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<String>,
}

pub(super) fn read(
    config: &Config,
    reader: &AnalysisReader,
    query: &Query,
) -> Result<Overview, ApiError> {
    let scoped = QueryFilter {
        limit: Some(0),
        offset: 0,
        ..query.filter()
    };
    let node = QueryFilter {
        node: scoped.node.clone(),
        limit: Some(0),
        ..Default::default()
    };
    let all = QueryFilter {
        limit: Some(0),
        ..Default::default()
    };
    let node_only = scoped.pod.is_none() && scoped.pid.is_none();
    let node_sockets = reader
        .sockets(&node, None, None, None, None, false, false, false)?
        .items;
    let scoped_sockets;
    let sockets = if node_only {
        &node_sockets
    } else {
        scoped_sockets = reader
            .sockets(&scoped, None, None, None, None, false, false, false)?
            .items;
        &scoped_sockets
    };
    let refs = reader
        .open_files(&scoped, None, Some("socket"), None, false)?
        .items;
    let captured: HashSet<_> = node_sockets
        .iter()
        .map(|socket| (socket.node_id.as_str(), socket.sock_addr.as_str()))
        .collect();
    let unresolved: HashSet<_> = refs
        .iter()
        .filter_map(|reference| {
            let address = reference
                .sk_addr
                .as_deref()
                .filter(|address| !address.trim().is_empty())?;
            let key = (reference.node_id.as_str(), address);
            (!captured.contains(&key)).then_some(key)
        })
        .collect();

    let pods = reader.pods(&all, None, None)?.items;
    let connections = reader.conntrack(&node, None, None, None, false)?.items;
    let relations = reader
        .peer_relations(&node, None, None, Some("conntrack_dnat"), false)?
        .items;
    let config = network_config(config, reader, query.node.clone())?;
    let topology = Topology::new(&node_sockets, &connections, &pods, &relations, &config);
    let mut overview = summarize(sockets, &pods, &topology);
    overview.unresolved_references = unresolved.len();
    if node_only {
        overview.external_conntrack = Some(
            connections
                .iter()
                .filter(|row| topology.is_external(row))
                .count(),
        );
    }
    if let Some(pod_id) = scoped.pod.as_deref() {
        overview.pod_name = pods
            .iter()
            .find(|pod| {
                pod.pod_uid == pod_id
                    && scoped.node.as_ref().is_none_or(|node| pod.node_id == *node)
            })
            .and_then(|pod| pod.pod_name.clone());
    }
    if scoped.pid.is_some() {
        let process_filter = QueryFilter {
            pid: scoped.pid,
            limit: Some(1),
            ..node
        };
        let process = reader.processes(&process_filter, None, None, None, None, false, false)?;
        overview.process_count = Some(process.total);
        overview.process_name = process.items.into_iter().next().map(|process| process.comm);
    }
    Ok(overview)
}

fn summarize(sockets: &[SocketView], pods: &[PodView], topology: &Topology<'_>) -> Overview {
    let namespaces: HashMap<_, _> = pods
        .iter()
        .filter_map(|pod| {
            Some((
                (pod.node_id.as_str(), pod.pod_uid.as_str()),
                pod.pod_namespace.as_deref()?,
            ))
        })
        .collect();
    let mut overview = Overview {
        total: sockets.len(),
        ..Default::default()
    };
    let mut pod_indices = HashMap::new();
    let mut peer_indices = HashMap::new();
    for socket in sockets {
        let ip = parse_ip(socket.dst_ip.as_deref());
        if let Some(group) = socket_group(socket, ip) {
            *overview.groups.entry(group).or_default() += 1;
            continue;
        }
        let scope = topology.scope(
            &socket.node_id,
            &socket.protocol,
            socket.netns_inum,
            endpoint(parse_ip(socket.src_ip.as_deref()), socket.src_port),
            ip,
            socket.dst_port,
        );
        *overview.scopes.entry(scope).or_default() += 1;
        let mut seen = HashSet::new();
        for owner in &socket.owners {
            let Some(pod) = owner
                .pod_uid
                .as_deref()
                .filter(|pod| !pod.is_empty() && seen.insert(*pod))
            else {
                continue;
            };
            let node = socket.node_id.as_str();
            let index = *pod_indices.entry((node, pod)).or_insert_with(|| {
                overview.pods.push(Bucket {
                    label: owner
                        .pod_name
                        .as_deref()
                        .filter(|name| !name.is_empty())
                        .unwrap_or(pod)
                        .into(),
                    node: Some(node.into()),
                    pod: Some(pod.into()),
                    namespace: namespaces.get(&(node, pod)).map(|name| (*name).into()),
                    ..Default::default()
                });
                overview.pods.len() - 1
            });
            *overview.pods[index].scopes.entry(scope).or_default() += 1;
        }
        let Some(ip) = ip.filter(|_| scope != "unknown") else {
            continue;
        };
        overview.with_peer += 1;
        let index = *peer_indices
            .entry((ip, socket.dst_port))
            .or_insert_with(|| {
                let label = match socket.dst_port {
                    Some(port) if ip.is_ipv6() => format!("[{ip}]:{port}"),
                    Some(port) => format!("{ip}:{port}"),
                    None => ip.to_string(),
                };
                overview.peers.push(Bucket {
                    label,
                    ip: Some(ip.to_string()),
                    port: socket.dst_port.map(|port| port.to_string()),
                    ..Default::default()
                });
                overview.peers.len() - 1
            });
        *overview.peers[index].scopes.entry(scope).or_default() += 1;
    }
    overview
}

// Keep the overview classifications aligned with the evidence filters in networkEvidenceV13.ts.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Protocol {
    Tcp,
    Udp,
    Other,
}

impl Protocol {
    fn from(value: &str) -> Self {
        if value.eq_ignore_ascii_case("tcp") {
            Self::Tcp
        } else if value.eq_ignore_ascii_case("udp") {
            Self::Udp
        } else {
            Self::Other
        }
    }
}

fn parse_ip(value: Option<&str>) -> Option<IpAddr> {
    let ip: IpAddr = value?.parse().ok()?;
    Some(match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        _ => ip,
    })
}

fn endpoint(ip: Option<IpAddr>, port: Option<i64>) -> Option<SocketAddr> {
    let ip = ip.filter(|ip| !ip.is_unspecified())?;
    let port = u16::try_from(port?).ok().filter(|port| *port != 0)?;
    Some(SocketAddr::new(ip, port))
}

fn service_endpoint(value: &str) -> Option<SocketAddr> {
    let (ip, port) = value.rsplit_once(':')?;
    if port.len() > 5 || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let ip = ip.strip_prefix('[').unwrap_or(ip);
    let ip = ip.strip_suffix(']').unwrap_or(ip);
    endpoint(parse_ip(Some(ip)), port.parse().ok())
}

fn socket_group(socket: &SocketView, ip: Option<IpAddr>) -> Option<&'static str> {
    let protocol = Protocol::from(&socket.protocol);
    let no_peer = ip.is_none_or(|ip| ip.is_unspecified());
    let connected_tcp = protocol == Protocol::Tcp
        && matches!(
            socket.state.to_ascii_uppercase().as_str(),
            "SYN_SENT"
                | "SYN_RECV"
                | "ESTABLISHED"
                | "FIN_WAIT1"
                | "FIN_WAIT2"
                | "TIME_WAIT"
                | "CLOSE_WAIT"
                | "LAST_ACK"
                | "CLOSING"
                | "NEW_SYN_RECV"
        );
    if no_peer
        && protocol != Protocol::Other
        && ((socket.dst_ip.is_some() && ip.is_none())
            || connected_tcp
            || (protocol == Protocol::Udp && socket.dst_port.is_some_and(|port| port > 0)))
    {
        return None;
    }
    if socket.family == "AF_UNIX" || socket.protocol.eq_ignore_ascii_case("unix") {
        return Some("unix");
    }
    if socket.family == "AF_NETLINK" || socket.protocol == "AF_NETLINK" {
        return Some("netlink");
    }
    if protocol == Protocol::Tcp && socket.state.eq_ignore_ascii_case("LISTEN") {
        return Some("tcp_listen");
    }
    no_peer.then_some("no_peer")
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
struct Flow<'a> {
    node: &'a str,
    protocol: Protocol,
    local: SocketAddr,
    peer: SocketAddr,
}

impl<'a> Flow<'a> {
    fn new(
        node: &'a str,
        protocol: Protocol,
        local: Option<SocketAddr>,
        peer: Option<SocketAddr>,
    ) -> Option<Self> {
        let (local, peer) = (local?, peer?);
        (!node.is_empty() && protocol != Protocol::Other && local != peer).then_some(Self {
            node,
            protocol,
            local,
            peer,
        })
    }

    fn reverse(self) -> Self {
        Self {
            local: self.peer,
            peer: self.local,
            ..self
        }
    }
}

const SEEN_REPLY: i64 = 1 << 1;
const DST_NAT: i64 = (1 << 5) | (1 << 8);

fn original_flow(row: &ConntrackView) -> Option<Flow<'_>> {
    Flow::new(
        &row.node_id,
        Protocol::from(&row.protocol),
        endpoint(parse_ip(Some(&row.orig_src_ip)), Some(row.orig_src_port)),
        endpoint(parse_ip(Some(&row.orig_dst_ip)), Some(row.orig_dst_port)),
    )
}

fn destination_nat(row: &ConntrackView) -> bool {
    let original = endpoint(parse_ip(Some(&row.orig_dst_ip)), Some(row.orig_dst_port));
    let translated = endpoint(parse_ip(Some(&row.reply_src_ip)), Some(row.reply_src_port));
    row.status_bits & DST_NAT == DST_NAT
        && original.is_some()
        && translated.is_some()
        && original != translated
}

#[derive(Default)]
struct Topology<'a> {
    addresses: HashSet<IpAddr>,
    services: HashMap<(&'a str, SocketAddr), HashSet<&'a str>>,
    flows: HashSet<Flow<'a>>,
    scoped_flows: HashSet<(Flow<'a>, i64)>,
}

impl<'a> Topology<'a> {
    fn new(
        sockets: &'a [SocketView],
        conntrack: &'a [ConntrackView],
        pods: &[PodView],
        relations: &'a [PeerRelationView],
        config: &NetworkConfig,
    ) -> Self {
        let mut pod_addresses = HashSet::new();
        let mut pod_namespaces: HashMap<_, Vec<_>> = HashMap::new();
        for pod in pods {
            let Some(ip) = parse_ip(pod.pod_ip.as_deref()) else {
                continue;
            };
            pod_addresses.insert(ip);
            if let Some(namespace) = pod.netns_inum {
                pod_namespaces
                    .entry((pod.node_id.as_str(), ip))
                    .or_default()
                    .push(namespace);
            }
        }
        let host_namespaces: HashSet<_> = config
            .host_netns
            .iter()
            .map(|(node, ns)| (node.as_str(), *ns))
            .collect();
        let mut host_addresses = HashSet::new();
        let mut listeners = HashSet::new();
        let mut captured_flows = HashSet::new();
        for socket in sockets {
            let node = socket.node_id.as_str();
            let protocol = Protocol::from(&socket.protocol);
            let local = endpoint(parse_ip(socket.src_ip.as_deref()), socket.src_port);
            let listener = protocol == Protocol::Tcp && socket.state.eq_ignore_ascii_case("LISTEN");
            if let (Some(local), Some(ns)) = (local, socket.netns_inum) {
                if host_namespaces.contains(&(node, ns)) {
                    host_addresses.insert((node, ns, local.ip()));
                }
                if listener {
                    listeners.insert((node, ns, local));
                }
            }
            if !listener {
                captured_flows.extend(Flow::new(
                    node,
                    protocol,
                    local,
                    endpoint(parse_ip(socket.dst_ip.as_deref()), socket.dst_port),
                ));
            }
        }
        let mut flows: HashSet<_> = captured_flows
            .iter()
            .copied()
            .filter(|flow| captured_flows.contains(&flow.reverse()))
            .collect();
        let mut scoped_flows = HashSet::new();
        for row in conntrack
            .iter()
            .filter(|row| row.status_bits & SEEN_REPLY != 0)
        {
            let node = row.node_id.as_str();
            let protocol = Protocol::from(&row.protocol);
            let Some(original) = original_flow(row) else {
                continue;
            };
            let Some(reply_source) =
                endpoint(parse_ip(Some(&row.reply_src_ip)), Some(row.reply_src_port))
            else {
                continue;
            };
            let translated = destination_nat(row);
            if !translated && original.peer != reply_source {
                continue;
            }
            let reaches_pod = translated && pod_addresses.contains(&reply_source.ip());
            let reaches_listener = protocol == Protocol::Tcp
                && row
                    .netns_inum
                    .is_some_and(|ns| listeners.contains(&(node, ns, reply_source)));
            if reaches_pod || reaches_listener {
                flows.insert(original);
            }
            if !translated
                && row
                    .netns_inum
                    .is_some_and(|ns| host_addresses.contains(&(node, ns, original.local.ip())))
            {
                let reply = Flow::new(
                    node,
                    protocol,
                    Some(reply_source),
                    endpoint(parse_ip(Some(&row.reply_dst_ip)), Some(row.reply_dst_port)),
                );
                let reverse = original.reverse();
                if reply == Some(reverse) {
                    if let Some(namespaces) = pod_namespaces.get(&(node, reply_source.ip())) {
                        scoped_flows.extend(namespaces.iter().map(|ns| (reverse, *ns)));
                    }
                }
            }
        }
        let mut services: HashMap<_, HashSet<_>> = HashMap::new();
        for row in relations {
            if !matches!(
                row.relation_kind.as_str(),
                "conntrack_dnat" | "conntrack_dnat_timewait"
            ) || row
                .dst_pod_uid
                .as_deref()
                .is_none_or(|uid| uid.trim().is_empty())
                || row.src_node_id.is_empty()
                || row.protocol.is_empty()
            {
                continue;
            }
            if let Some(peer) = row.service_vip.as_deref().and_then(service_endpoint) {
                services
                    .entry((row.src_node_id.as_str(), peer))
                    .or_default()
                    .insert(row.protocol.as_str());
            }
        }
        pod_addresses.extend(
            config
                .service_ips
                .iter()
                .filter_map(|value| parse_ip(value.as_str())),
        );
        Self {
            addresses: pod_addresses,
            services,
            flows,
            scoped_flows,
        }
    }

    fn scope(
        &self,
        node: &str,
        protocol: &str,
        ns: Option<i64>,
        local: Option<SocketAddr>,
        peer_ip: Option<IpAddr>,
        peer_port: Option<i64>,
    ) -> &'static str {
        let Some(ip) = peer_ip.filter(|ip| !ip.is_unspecified()) else {
            return "unknown";
        };
        if ip.is_loopback() {
            return "loop";
        }
        if self.addresses.contains(&ip) {
            return "cluster";
        }
        let peer = endpoint(Some(ip), peer_port);
        if peer
            .and_then(|peer| self.services.get(&(node, peer)))
            .is_some_and(|protocols| {
                protocols
                    .iter()
                    .any(|value| value.eq_ignore_ascii_case(protocol))
            })
            || Flow::new(node, Protocol::from(protocol), local, peer).is_some_and(|flow| {
                self.flows.contains(&flow)
                    || ns.is_some_and(|ns| self.scoped_flows.contains(&(flow, ns)))
            })
        {
            return "cluster";
        }
        "external_candidate"
    }

    fn is_external(&self, row: &ConntrackView) -> bool {
        if original_flow(row).is_some_and(|flow| self.flows.contains(&flow)) {
            return false;
        }
        let (ip, port) = if destination_nat(row) {
            (&row.reply_src_ip, row.reply_src_port)
        } else {
            (&row.orig_dst_ip, row.orig_dst_port)
        };
        self.scope(
            &row.node_id,
            &row.protocol,
            None,
            endpoint(parse_ip(Some(&row.orig_src_ip)), Some(row.orig_src_port)),
            parse_ip(Some(ip)),
            Some(port),
        ) == "external_candidate"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overview_uses_node_protocol_and_namespace_when_classifying_peers() {
        let mut topology = Topology::default();
        let service = "10.96.0.12:8443".parse::<SocketAddr>().unwrap();
        topology
            .services
            .insert(("node-a", service), HashSet::from(["TCP"]));
        let local = "10.244.0.10:80".parse::<SocketAddr>().unwrap();
        let remote = "192.0.2.1:40000".parse::<SocketAddr>().unwrap();
        let flow = Flow::new("node-a", Protocol::Tcp, Some(local), Some(remote)).unwrap();
        topology.scoped_flows.insert((flow, 42));

        assert_eq!(
            topology.scope("node-a", "tcp", None, None, Some(service.ip()), Some(8443)),
            "cluster"
        );
        assert_eq!(
            topology.scope("node-b", "tcp", None, None, Some(service.ip()), Some(8443)),
            "external_candidate"
        );
        assert_eq!(
            topology.scope("node-a", "udp", None, None, Some(service.ip()), Some(8443)),
            "external_candidate"
        );
        assert_eq!(
            topology.scope(
                "node-a",
                "tcp",
                Some(42),
                Some(local),
                Some(remote.ip()),
                Some(40000)
            ),
            "cluster"
        );
        assert_eq!(
            topology.scope(
                "node-a",
                "tcp",
                Some(43),
                Some(local),
                Some(remote.ip()),
                Some(40000)
            ),
            "external_candidate"
        );
        assert_eq!(
            topology.scope(
                "node-a",
                "tcp",
                None,
                None,
                parse_ip(Some("::ffff:127.0.0.1")),
                Some(80)
            ),
            "loop"
        );
        assert_eq!(
            topology.scope("node-a", "tcp", None, None, parse_ip(Some("::")), Some(80)),
            "unknown"
        );
    }
}
