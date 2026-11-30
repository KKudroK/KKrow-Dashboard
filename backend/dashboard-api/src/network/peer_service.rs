use super::{Catalog, Peer, ProcessOwners, is_listening, socket_evidence_id};
use rrudrok_storage::reader::{DbCapabilities, ProcessView, SocketView};
use rusqlite::Connection;
use serde::Serialize;
use std::{collections::HashMap, net::IpAddr};

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    KubernetesApi,
    NodeHostService,
}

#[derive(Serialize)]
pub(super) struct Evidence<'a> {
    kind: Kind,
    node_name: &'a str,
    process_name: &'a str,
    host_pid: i64,
    listener_id: String,
    connected_socket_id: Option<String>,
}

struct Receiver<'a> {
    listener: &'a SocketView,
    connected: Option<&'a SocketView>,
    // Keep unresolved concrete bindings so a second namespace or owner cannot be overlooked.
    owner: Option<(&'a ProcessView, Kind)>,
}

#[derive(Default)]
pub(super) struct Receivers<'a>(HashMap<Peer, Vec<Receiver<'a>>>);

impl<'a> Receivers<'a> {
    pub(super) fn collect(
        catalog: &Catalog,
        sockets: &'a [SocketView],
        owners: &ProcessOwners<'a>,
    ) -> anyhow::Result<Self> {
        let host_cgroups = HostCgroups::read(catalog)?;
        Ok(Self::index(sockets, owners, |process| {
            host_cgroups.contains(catalog, process)
        }))
    }

    fn index(
        sockets: &'a [SocketView],
        owners: &ProcessOwners<'a>,
        is_host: impl Fn(&ProcessView) -> bool,
    ) -> Self {
        let mut local_connections = HashMap::<_, Vec<_>>::new();
        let tcp = sockets
            .iter()
            .filter(|socket| socket.protocol.eq_ignore_ascii_case("tcp"));
        for socket in tcp.clone().filter(|socket| {
            socket
                .state
                .as_deref()
                .is_some_and(|state| state.eq_ignore_ascii_case("established"))
        }) {
            if let (Some(netns), Some(local)) = (socket.netns_inum, local_endpoint(socket)) {
                local_connections
                    .entry((socket.node_name.as_str(), netns, local.port))
                    .or_default()
                    .push((local, socket));
            }
        }

        let mut receivers = Self::default();
        for listener in tcp.filter(|socket| is_listening(socket.state.as_deref())) {
            let (Some(netns), Some(ip), Some(port)) = (
                listener.netns_inum,
                listener
                    .src_ip
                    .as_deref()
                    .and_then(|ip| ip.parse::<IpAddr>().ok()),
                listener
                    .src_port
                    .filter(|&port| port > 0)
                    .and_then(|port| u16::try_from(port).ok()),
            ) else {
                continue;
            };
            let owner = match listener.owner_pids.as_slice() {
                [pid] => owners.unique(&listener.node_name, *pid),
                _ => None,
            };
            let typed_owner =
                owner.and_then(|process| classify(process, &is_host).map(|kind| (process, kind)));
            if !ip.is_unspecified() {
                receivers
                    .0
                    .entry(Peer {
                        ip: ip.to_canonical(),
                        port: Some(port),
                    })
                    .or_default()
                    .push(Receiver {
                        listener,
                        connected: None,
                        owner: typed_owner,
                    });
                continue;
            }
            let Some(owner) = owner else { continue };
            // A wildcard bind carries no destination IP. Require a connection using this local
            // port, owned by the listener's process on the same node and network namespace.
            for &(local, connected) in local_connections
                .get(&(listener.node_name.as_str(), netns, Some(port)))
                .into_iter()
                .flatten()
                .filter(|(local, socket)| {
                    socket.owner_pids.as_slice() == [owner.host_pid]
                        && (ip.is_ipv6() || local.ip.is_ipv4())
                })
            {
                receivers.0.entry(local).or_default().push(Receiver {
                    listener,
                    connected: Some(connected),
                    owner: typed_owner,
                });
            }
        }
        receivers
    }

    pub(super) fn find(
        &self,
        catalog: &Catalog,
        socket: &SocketView,
        peer: Peer,
    ) -> Option<Evidence<'a>> {
        let receiver = self.receiver(socket, peer)?;
        let (owner, kind) = receiver.owner?;
        Some(Evidence {
            kind,
            node_name: &receiver.listener.node_name,
            process_name: &owner.comm,
            host_pid: owner.host_pid,
            listener_id: socket_evidence_id(catalog, receiver.listener),
            connected_socket_id: receiver
                .connected
                .map(|socket| socket_evidence_id(catalog, socket)),
        })
    }

    fn receiver(&self, origin: &SocketView, peer: Peer) -> Option<&Receiver<'a>> {
        if !origin.protocol.eq_ignore_ascii_case("tcp") {
            return None;
        }
        let mut candidates = self.0.get(&peer)?.iter().filter(|receiver| {
            !peer.ip.is_loopback()
                || (origin.node_name == receiver.listener.node_name
                    && origin.netns_inum == receiver.listener.netns_inum)
        });
        let first = candidates.next()?;
        let (owner, _) = first.owner?;
        let mut evidence = first;
        for candidate in candidates {
            if candidate.listener.netns_inum != first.listener.netns_inum
                || !candidate
                    .owner
                    .is_some_and(|(other, _)| std::ptr::eq(owner, other))
            {
                return None;
            }
            if candidate.connected.is_none() {
                evidence = candidate;
            }
        }
        Some(evidence)
    }
}

fn local_endpoint(socket: &SocketView) -> Option<Peer> {
    let port = socket.src_port.filter(|&port| port > 0)?;
    Peer::from_parts(socket.src_ip.as_deref(), Some(port))
}

fn classify(process: &ProcessView, is_host: impl Fn(&ProcessView) -> bool) -> Option<Kind> {
    if process.comm == "kube-apiserver"
        && process.pod_uid.is_some()
        && process.pod_namespace.as_deref() == Some("kube-system")
        && process
            .pod_name
            .as_deref()
            .is_some_and(|name| name == "kube-apiserver" || name.starts_with("kube-apiserver-"))
    {
        Some(Kind::KubernetesApi)
    } else if process.pod_uid.is_none()
        && process.pod_name.is_none()
        && process.pod_namespace.is_none()
        && process.container_id.is_none()
        && is_host(process)
    {
        Some(Kind::NodeHostService)
    } else {
        None
    }
}

struct HostCgroups<'a>(HashMap<Option<&'a str>, std::collections::HashSet<String>>);

impl<'a> HostCgroups<'a> {
    fn read(catalog: &'a Catalog) -> anyhow::Result<Self> {
        let reader = &catalog.reader;
        let sources = if reader.sub_nodes.is_empty() {
            vec![(None, &reader.conn, &reader.caps)]
        } else {
            reader
                .sub_nodes
                .iter()
                .map(|node| (Some(node.node_id.as_str()), &node.conn, &node.caps))
                .collect()
        };
        Ok(Self(
            sources
                .into_iter()
                .map(|(node, conn, caps)| Ok((node, read_host_processes(conn, caps)?)))
                .collect::<anyhow::Result<_>>()?,
        ))
    }

    fn contains(&self, catalog: &Catalog, process: &ProcessView) -> bool {
        let node_id = catalog.node_id(&process.node_name);
        if let Some((prefix, key)) = process.process_key.split_once(':') {
            if let Some(keys) = self.0.get(&Some(node_id)) {
                return prefix == node_id && keys.contains(key);
            }
        }
        self.0
            .get(&None)
            .is_some_and(|keys| keys.contains(&process.process_key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: i64, name: &str) -> ProcessView {
        ProcessView {
            process_key: pid.to_string(),
            node_name: "test-node".into(),
            target_id: None,
            host_pid: pid,
            host_tgid: None,
            ppid: None,
            comm: name.into(),
            starttime_ticks: None,
            pod_uid: None,
            pod_name: None,
            pod_namespace: None,
            container_id: None,
            match_status: String::new(),
            runtime_family: None,
            runtime_version: None,
        }
    }

    fn socket(ip: &str, port: i64, state: &str, pid: i64) -> SocketView {
        SocketView {
            node_name: "test-node".into(),
            socket_id: None,
            sock_address: String::new(),
            protocol: "TCP".into(),
            state: Some(state.into()),
            netns_inum: Some(42),
            src_ip: Some(ip.into()),
            src_port: Some(port),
            dst_ip: None,
            dst_port: None,
            unix_path: None,
            owner_pids: vec![pid],
            payload_recovered_bytes: None,
            payload_preview: None,
        }
    }

    #[test]
    fn same_ip_uses_the_receiving_owner_and_transport() {
        let ip = "192.0.2.15";
        let mut api = process(1, "kube-apiserver");
        api.pod_uid = Some("api-uid".into());
        api.pod_name = Some("kube-apiserver-test-node".into());
        api.pod_namespace = Some("kube-system".into());
        let processes = [
            api,
            process(2, "host-program"),
            process(3, "unknown-program"),
        ];
        let owners = ProcessOwners::index(&processes);
        let sockets = [
            socket(ip, 16001, "LISTEN", 1),
            socket("::", 16002, "LISTEN", 2),
            socket(ip, 16002, "ESTABLISHED", 2),
            socket("::", 16003, "LISTEN", 2),
            socket(ip, 16003, "ESTABLISHED", 3),
            socket(ip, 16004, "LISTEN", 3),
        ];
        let services = Receivers::index(&sockets, &owners, |owner| owner.host_pid == 2);
        let mut origin = socket("192.0.2.20", 30001, "ESTABLISHED", 4);
        origin.node_name = "other-node".into();
        let peer = |port| Peer::from_parts(Some(ip), Some(port)).unwrap();
        let kind = |port| {
            services
                .receiver(&origin, peer(port))
                .and_then(|r| r.owner)
                .map(|(_, kind)| kind)
        };
        assert!(matches!(kind(16001), Some(Kind::KubernetesApi)));
        assert!(matches!(kind(16002), Some(Kind::NodeHostService)));
        assert!(
            services
                .receiver(&origin, peer(16002))
                .unwrap()
                .connected
                .is_some()
        );
        assert!(kind(16003).is_none());
        assert!(kind(16004).is_none());
        origin.protocol = "UDP".into();
        assert!(services.receiver(&origin, peer(16001)).is_none());
    }

    #[test]
    fn ambiguous_and_cross_namespace_loopback_receivers_stay_unconfirmed() {
        let processes = [process(1, "one"), process(2, "two")];
        let owners = ProcessOwners::index(&processes);
        let duplicate = |ip| SocketView {
            netns_inum: Some(43),
            ..socket(ip, 16000, "LISTEN", 2)
        };
        let sockets = [
            socket("127.0.0.1", 16000, "LISTEN", 1),
            duplicate("127.0.0.1"),
            socket("192.0.2.15", 16000, "LISTEN", 1),
            duplicate("192.0.2.15"),
        ];
        let services = Receivers::index(&sockets, &owners, |_| true);
        let mut origin = socket("127.0.0.1", 30001, "ESTABLISHED", 3);
        let loopback = Peer::from_parts(Some("127.0.0.1"), Some(16000)).unwrap();
        let ambiguous = Peer::from_parts(Some("192.0.2.15"), Some(16000)).unwrap();
        assert!(services.receiver(&origin, ambiguous).is_none());
        assert_eq!(
            services
                .receiver(&origin, loopback)
                .unwrap()
                .owner
                .unwrap()
                .0
                .host_pid,
            1
        );
        origin.node_name = "other-node".into();
        assert!(services.receiver(&origin, loopback).is_none());
    }
}

fn read_host_processes(
    conn: &Connection,
    caps: &DbCapabilities,
) -> anyhow::Result<std::collections::HashSet<String>> {
    if !["process_key", "cgroup_path"]
        .iter()
        .all(|column| caps.has_col("processes", column))
    {
        return Ok(Default::default());
    }
    let mut stmt = conn
        .prepare("SELECT process_key, cgroup_path FROM processes WHERE cgroup_path IS NOT NULL")?;
    let mut rows = stmt.query([])?;
    let mut keys = std::collections::HashSet::new();
    while let Some(row) = rows.next()? {
        let path: String = row.get(1)?;
        if (path == "/init.scope"
            || path.starts_with("/system.slice/")
            || path.starts_with("/user.slice/"))
            && !path.split('/').any(|part| {
                ["kubepods", "cri-containerd-", "crio-", "docker-", "libpod-"]
                    .iter()
                    .any(|prefix| part.starts_with(prefix))
            })
        {
            keys.insert(row.get(0)?);
        }
    }
    Ok(keys)
}
