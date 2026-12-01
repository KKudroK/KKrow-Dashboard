use super::{evidence_id, row, socket_evidence_id, Network, ProcessOwners};
use crate::repository::{all, Catalog};
use rrudrok_storage::{
    diff::{NetworkDiffItem, NetworkSignatureItem, PodDiffPair, PodRefSummary},
    net::normalize_ip,
    reader::ChainView,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const CHAIN_KINDS: &[&str] = &[
    "conntrack_snat_egress",
    "intra_pod_loopback",
    "intra_pod_unix",
    "tls_egress_chain",
    "cri_exec_chain",
    "cri_control_chain",
];

pub(super) type Signatures = HashMap<(String, String), Vec<NetworkSignatureItem>>;

#[derive(Serialize)]
pub(super) struct EvidenceRef {
    id: String,
    kind: &'static str,
    node_id: String,
    pod_uid: String,
}

type SignatureKey = (String, String, String, String, String);

#[derive(Default)]
pub(super) struct Index(HashMap<SignatureKey, Option<EvidenceRef>>);

fn signature_key(
    (node, pod): (&str, &str),
    (kind, key, summary): (&str, &str, &str),
) -> SignatureKey {
    (
        node.into(),
        pod.into(),
        kind.into(),
        key.into(),
        summary.into(),
    )
}

fn chain_participants(chain: &ChainView) -> impl Iterator<Item = (&str, &str)> {
    [
        (chain.src_node.as_deref(), chain.src_pod_uid.as_deref()),
        (chain.dst_node.as_deref(), chain.dst_pod_uid.as_deref()),
    ]
    .into_iter()
    .filter_map(|(node, pod)| Some((node?, pod?)))
}

impl Index {
    pub(super) fn load(c: &Catalog, pairs: &[PodDiffPair]) -> Self {
        let kinds: HashSet<_> = pairs
            .iter()
            .flat_map(|pair| &pair.network_diffs)
            .map(|item| item.kind.as_str())
            .collect();
        let mut index = Self::default();

        if kinds.contains("external_socket") {
            if let (Ok(net), Ok(processes)) = (c.network_records(), c.processes()) {
                let owners = ProcessOwners::index(processes);
                for socket in &net.sockets {
                    let (Some(ip), Some(port)) =
                        (normalize_ip(socket.dst_ip.as_deref()), socket.dst_port)
                    else {
                        continue;
                    };
                    let peer = format!("{ip}:{port}");
                    for owner in socket
                        .owner_pids
                        .iter()
                        .filter_map(|pid| owners.unique(&socket.node_name, *pid))
                    {
                        let Some(uid) = owner.pod_uid.as_deref() else {
                            continue;
                        };
                        let summary = format!("{} {} -> {peer}", owner.comm, socket.protocol);
                        index.add(
                            c,
                            (&socket.node_name, uid),
                            ("external_socket", &peer, &summary),
                            ("socket", socket_evidence_id(c, socket)),
                        );
                    }
                }
            }
        }

        if kinds.contains("outbound_http_client") {
            if let Ok(sessions) = c.reader.sessions(&all()) {
                for session in sessions
                    .iter()
                    .filter(|session| session.source_kind == "go_http_client")
                {
                    let Some(uid) = session.pod_uid.as_deref() else {
                        continue;
                    };
                    let peer = session
                        .host_header
                        .as_deref()
                        .or(session.path_or_uri.as_deref())
                        .or(session.remote_endpoint.as_deref())
                        .unwrap_or("-");
                    let summary = format!(
                        "{} {peer}",
                        session.method_or_status.as_deref().unwrap_or("CLIENT")
                    );
                    index.add(
                        c,
                        (&session.node_name, uid),
                        ("outbound_http_client", peer, &summary),
                        ("session", evidence_id("session", None, &session.session_id)),
                    );
                }
            }
        }

        if CHAIN_KINDS.iter().any(|kind| kinds.contains(kind)) {
            if let Ok(chains) = c.reader.chains(&all()) {
                for chain in chains
                    .iter()
                    .filter(|chain| kinds.contains(chain.chain_kind.as_str()))
                {
                    let key = chain
                        .dst_endpoint
                        .as_deref()
                        .or(chain.payload_summary.as_deref())
                        .unwrap_or(&chain.chain_kind);
                    let summary = chain.payload_summary.as_deref().unwrap_or(key);
                    for pod in chain_participants(chain) {
                        index.add(
                            c,
                            pod,
                            (&chain.chain_kind, key, summary),
                            ("chain", evidence_id("chain", None, &chain.chain_id)),
                        );
                    }
                }
            }
        }

        index
    }

    fn add(
        &mut self,
        c: &Catalog,
        pod: (&str, &str),
        signature: (&str, &str, &str),
        (kind, id): (&'static str, String),
    ) {
        self.0
            .entry(signature_key(pod, signature))
            .and_modify(|existing| {
                // Several raw observations may share one comparison signature.
                if existing.as_ref().is_some_and(|record| record.id != id) {
                    *existing = None;
                }
            })
            .or_insert_with(|| {
                Some(EvidenceRef {
                    id,
                    kind,
                    node_id: c.node_id(pod.0).into(),
                    pod_uid: pod.1.into(),
                })
            });
    }

    pub(super) fn resolve(
        &self,
        signatures: &Signatures,
        pair: &PodDiffPair,
        item: &NetworkDiffItem,
    ) -> Option<&EvidenceRef> {
        let (owner, other) = match item.side.as_str() {
            "left_only" => (&pair.baseline, &pair.target),
            "right_only" => (&pair.target, &pair.baseline),
            _ => return None,
        };
        let signatures_for =
            |pod: &PodRefSummary| signatures.get(&(pod.node_name.clone(), pod.pod_uid.clone()));
        let other_keys = signatures_for(other)?;
        let mut matches = signatures_for(owner)?.iter().filter(|signature| {
            signature.kind == item.kind
                && signature.summary == item.summary
                && !other_keys
                    .iter()
                    .any(|other| other.kind == signature.kind && other.key == signature.key)
        });
        let signature = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        self.0
            .get(&signature_key(
                (&owner.node_name, &owner.pod_uid),
                (&item.kind, &signature.key, &item.summary),
            ))?
            .as_ref()
    }
}

pub(super) fn chain_rows(network: &Network) -> anyhow::Result<Vec<Value>> {
    let c = network.catalog;
    let mut rows = Vec::new();
    for chain in c.reader.chains(&all())? {
        if !CHAIN_KINDS.contains(&chain.chain_kind.as_str()) {
            continue;
        }
        let Some((node, _)) =
            chain_participants(&chain).find(|(node, pod)| network.matches(node, &[*pod], &[]))
        else {
            continue;
        };
        let mut item = row(
            c,
            "chain",
            node,
            evidence_id("chain", None, &chain.chain_id),
            json!(chain.chain_id),
            json!({
                "chain_kind": chain.chain_kind, "source_node": chain.src_node, "destination_node": chain.dst_node,
                "source_process": chain.src_comm, "destination_process": chain.dst_comm, "service_address": chain.service_vip,
                "summary": chain.payload_summary, "correlation_ids": chain.correlation_ids,
            }),
        );
        item["local"] = json!(chain.src_endpoint);
        item["peer"] = json!(chain.dst_endpoint);
        item["state"] = json!(chain.confidence);
        rows.push(item);
    }
    Ok(rows)
}
