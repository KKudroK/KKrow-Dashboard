use super::{is_listening, socket_evidence_id, Catalog, Peer, ProcessOwners};
use rrudrok_storage::{ProcessView, SocketView};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
};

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
    owner: Option<(&'a ProcessView, Kind)>,
}

#[derive(Default)]
pub(super) struct Receivers<'a>(HashMap<Peer, Vec<Receiver<'a>>>);

impl<'a> Receivers<'a> {
    pub(super) fn collect(
        catalog: &Catalog,
        sockets: &[&'a SocketView],
        owners: &ProcessOwners<'a>,
    ) -> anyhow::Result<Self> {
        let host_keys = read_host_processes(catalog)?;
        Ok(Self::index(sockets, owners, |process| {
            host_keys.contains(&(process.node_id.clone(), process.process_key.clone()))
        }))
    }

    fn index(
        sockets: &[&'a SocketView],
        owners: &ProcessOwners<'a>,
        is_host: impl Fn(&ProcessView) -> bool,
    ) -> Self {
        let mut local_connections = HashMap::<_, Vec<_>>::new();
        let tcp = sockets
            .iter()
            .copied()
            .filter(|socket| socket.protocol.eq_ignore_ascii_case("tcp"));
        for socket in tcp
            .clone()
            .filter(|socket| socket.state.eq_ignore_ascii_case("established"))
        {
            if let (Some(netns), Some(local)) = (socket.netns_inum, local_endpoint(socket)) {
                local_connections
                    .entry((socket.node_id.as_str(), netns, local.port))
                    .or_default()
                    .push((local, socket));
            }
        }

        let mut receivers = Self::default();
        for listener in tcp.filter(|socket| is_listening(Some(&socket.state))) {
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
            let distinct_pids: Vec<i64> = {
                let mut v: Vec<i64> = listener.owners.iter().map(|o| o.host_pid).collect();
                v.sort_unstable();
                v.dedup();
                v
            };
            let owner = match distinct_pids.as_slice() {
                [pid] => owners.unique_pid(&listener.node_id, *pid),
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
            for &(local, connected) in local_connections
                .get(&(listener.node_id.as_str(), netns, Some(port)))
                .into_iter()
                .flatten()
                .filter(|(local, socket)| {
                    socket
                        .owners
                        .iter()
                        .all(|o| o.host_pid == owner.host_pid)
                        && !socket.owners.is_empty()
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

    pub(super) fn find<'c>(
        &self,
        catalog: &'c Catalog,
        socket: &SocketView,
        peer: Peer,
    ) -> Option<Evidence<'c>>
    where
        'a: 'c,
    {
        let receiver = self.receiver(socket, peer)?;
        let (owner, kind) = receiver.owner?;
        Some(Evidence {
            kind,
            node_name: catalog.node_name(&receiver.listener.node_id),
            process_name: &owner.comm,
            host_pid: owner.host_pid,
            listener_id: socket_evidence_id(receiver.listener),
            connected_socket_id: receiver.connected.map(socket_evidence_id),
        })
    }

    fn receiver(&self, origin: &SocketView, peer: Peer) -> Option<&Receiver<'a>> {
        if !origin.protocol.eq_ignore_ascii_case("tcp") {
            return None;
        }
        let mut candidates = self.0.get(&peer)?.iter().filter(|receiver| {
            !peer.ip.is_loopback()
                || (origin.node_id == receiver.listener.node_id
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

fn read_host_processes(catalog: &Catalog) -> anyhow::Result<HashSet<(String, String)>> {
    let mut keys = HashSet::new();
    for p in catalog.processes()? {
        if let Some(ref path) = p.cgroup_path {
            if (path == "/init.scope"
                || path.starts_with("/system.slice/")
                || path.starts_with("/user.slice/"))
                && !path.split('/').any(|part| {
                    ["kubepods", "cri-containerd-", "crio-", "docker-", "libpod-"]
                        .iter()
                        .any(|prefix| part.starts_with(prefix))
                })
            {
                keys.insert((p.node_id.clone(), p.process_key.clone()));
            }
        }
    }
    Ok(keys)
}
