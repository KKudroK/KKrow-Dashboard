//! Schema v13 Provenance Graph, Activity Evidence Inspector, and Standalone Raw Bytes API.
//!
//! Strictly reads pre-materialized `activities`, `activity_evidence`, `content_blobs`,
//! `processes`, `pods`, `sessions`, and `code_units` without heuristic inference or
//! scenario hardcoding.

use crate::{
    repository::{self, all, function_id, scoped_target_id, Catalog},
    routes::{ApiError, ApiResult, EntitySide, Filters},
};
mod index;
pub(crate) use index::GraphIndex;
use rrudrok_storage_v13::{read_blob_by_hex, ActivityView, ProcessView, QueryFilter};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

// Strictly the 9 canonical relationships from KAIROS (Cheng et al., IEEE S&P 2024, Table 1):
// Process->Process: start, close, clone | Process->File: open, exec, read, write | Process->Socket: send, receive
const CANONICAL_VERBS: &[&str] = &[
    "start",
    "close",
    "clone",
    "open",
    "exec",
    "read",
    "write",
    "send",
    "receive",
];

const TEMPORAL_STATES: &[&str] = &["residual", "retained", "in_progress"];
const PROVENANCE_SCOPES: &[&str] = &["focus", "memory_only", "all"];

fn file_position_basis(basis: &str) -> bool {
    matches!(basis, "open_file_read_pos" | "open_file_write_pos" | "open_file_rw_pos"
        | "open_file_rdonly_fpos_gt_0" | "open_file_wronly_fpos_gt_0" | "open_file_rdwr_cached_fpos_gt_0")
}

fn activity_certainty(a: &ActivityView) -> &str {
    let inferred_unlink = a.verb == "delete"
        && matches!(a.basis.as_str(), "unlinked_file_in_page_cache" | "unlinked_open_file")
        && matches!(a.certainty.as_str(), "observed" | "confirmed");
    if inferred_unlink
        || (matches!(a.verb.as_str(), "read" | "write") && file_position_basis(&a.basis))
    {
        "derived"
    } else {
        &a.certainty
    }
}

fn traffic_bytes(a: &ActivityView) -> Option<i64> {
    match a.basis.as_str() {
        "tcp_sock_bytes_received" | "tcp_sock_bytes_sent" => a.data_bytes,
        _ => None,
    }
}

/// Derive strictly objective, tool-independent memory-forensics-only highlight badges
/// purely from stored Schema v13 columns (`basis`, `evidence_tables`, `temporal_state`,
/// `detail_json`). Zero scenario/pod/path hardcoding.
fn objective_memory_badges(
    a: &ActivityView,
    evidence_tables: &BTreeSet<String>,
    runtime_family: Option<&str>,
    has_payload: bool,
) -> Vec<&'static str> {
    let mut badges: Vec<&'static str> = Vec::new();
    let basis = a.basis.as_str();

    let decrypted = a.detail_json.get("decrypted").and_then(Value::as_bool) == Some(true);
    if basis.contains("tls_decrypted") || (decrypted && (basis.contains("tls") || basis.contains("https"))) {
        badges.push("TLS Decrypted");
    } else if basis.contains("aead") && (decrypted || basis.contains("decrypted")) {
        badges.push("AEAD Decrypted");
    }

    if basis.starts_with("unlinked_")
        || basis.contains("memfd")
        || basis.contains("UNLINKED_EXEC")
    {
        badges.push("Unlinked / memfd");
    }
    if basis.starts_with("active_syscall:") || basis.starts_with("elf_thread_syscall:") {
        badges.push("Live Syscall");
    }
    if basis == "socket_sk_filter:cbpf" && evidence_tables.contains("socket_filters") {
        badges.push("cBPF Socket Filter");
    }
    if basis.starts_with("socket_skb:")
        || basis.starts_with("pipe_")
        || basis == "tty_buf"
        || basis == "stdio_buf"
        || basis.contains("kernel_socket_queue")
    {
        badges.push("Kernel Queue");
    }
    if basis.starts_with("runtime_subprocess") {
        badges.push("Runtime Subprocess");
    }
    if basis.starts_with("runtime_closed_file") {
        badges.push("Closed Handle");
    }
    if basis.starts_with("container_drift:") && !basis.contains("memfd") {
        badges.push("Container Drift");
    }
    if basis == "exited_task_slab" || basis == "exited_slab_ppid" {
        badges.push("Exited Task");
    }
    if basis == "residual_conntrack_flow" {
        badges.push("Residual Conntrack");
    }
    if has_payload && (evidence_tables.contains("file_extents")
        || (evidence_tables.contains("files") && file_position_basis(basis))
        || matches!(basis, "open_file_read_pos" | "open_file_write_pos" | "open_file_rw_pos"
            | "open_file_rdwr_cached_fpos_gt_0"))
    {
        badges.push("Page Cache");
    }

    let has_code_chain =
        evidence_tables.contains("code_units") || evidence_tables.contains("code_edges");
    if evidence_tables.contains("goroutines")
        || (has_code_chain && runtime_family == Some("go"))
    {
        badges.push("Go Stack");
    } else if has_code_chain && runtime_family == Some("rust") {
        badges.push("Rust Stack");
    } else if evidence_tables.contains("elf_threads") && has_code_chain {
        badges.push("Native Stack");
    }

    if a.temporal_state == "residual" && badges.is_empty() && has_payload {
        badges.push("Residual Payload");
    }

    badges
}

fn format_utf8_preview(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for ch in String::from_utf8_lossy(bytes).chars() {
        if ch == '\n' || ch == '\r' || ch == '\t' {
            out.push(ch);
        } else if ch.is_control() {
            out.push_str(&format!("\\x{:02x}", ch as u32));
        } else {
            out.push(ch);
        }
    }
    out
}

fn format_hex_dump(bytes: &[u8], base_offset: usize) -> String {
    let mut lines = Vec::new();
    for (idx, chunk) in bytes.chunks(16).enumerate() {
        let off = base_offset + idx * 16;
        let mut hex_part = String::with_capacity(48);
        let mut ascii_part = String::with_capacity(16);
        for (i, b) in chunk.iter().enumerate() {
            if i == 8 {
                hex_part.push(' ');
            }
            hex_part.push_str(&format!("{b:02x} "));
            if (0x20..=0x7e).contains(b) {
                ascii_part.push(*b as char);
            } else {
                ascii_part.push('.');
            }
        }
        lines.push(format!("{off:08x}  {hex_part:<49} |{ascii_part}|"));
    }
    lines.join("\n")
}

/// `GET /api/v1/provenance/graph`
pub fn graph(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.temporal_state.as_deref(), TEMPORAL_STATES)?;
    Filters::require_values(f.provenance_scope.as_deref(), PROVENANCE_SCOPES)?;

    let wanted_verbs: Option<BTreeSet<String>> = f.verb.as_deref().map(|raw| {
        raw.split(',')
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty())
            .collect()
    });
    let all_activities = c.activities();
    let mut verb_totals: BTreeMap<&str, usize> = CANONICAL_VERBS
        .iter()
        .copied()
        .chain(all_activities.iter().map(|activity| activity.verb.as_str()))
        .map(|verb| (verb, 0))
        .collect();
    if let Some(ref verbs) = wanted_verbs {
        if verbs.iter().any(|v| !verb_totals.contains_key(v.as_str())) {
            return Err(ApiError::Invalid);
        }
    }

    let scope = f.provenance_scope.as_deref().unwrap_or("focus");
    let show_shim_starts = wanted_verbs
        .as_ref()
        .is_some_and(|verbs| verbs.contains("start"));
    let wanted_process = f
        .process_id
        .as_deref()
        .map(|id| repository::find_process(c, id))
        .transpose()?;
    let search_q = f
        .search
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let procs = c.processes()?;
    let proc_by_key: HashMap<(&str, &str), &ProcessView> = procs
        .iter()
        .map(|p| ((p.node_id.as_str(), p.process_key.as_str()), p))
        .collect();
    let pod_name_by_uid: HashMap<&str, &str> = c
        .pods()?
        .iter()
        .filter_map(|p| Some((p.pod_uid.as_str(), p.pod_name.as_deref()?)))
        .collect();

    let ev_index = c.activity_ev_index();
    let empty_evidence = (0, BTreeSet::new());
    let total_all = all_activities.len();
    let index = &c.shared.provenance_index;
    let mut payload_matches = HashMap::new();
    let text_finder = search_q.as_deref().map(memchr::memmem::Finder::new);
    struct NodeSummary<'a> {
        count: usize,
        pod: Option<&'a str>,
        has_memory_evidence: bool,
    }
    let mut node_totals: HashMap<&str, NodeSummary<'_>> = HashMap::new();

    let mut available_pods: BTreeMap<&str, Value> = BTreeMap::new();
    let mut available_procs = HashMap::new();
    let mut temporal_totals = BTreeMap::from([
        ("residual", 0usize),
        ("retained", 0usize),
        ("in_progress", 0usize),
    ]);
    let mut verb_filter_total = 0usize;
    let mut with_data_total = 0usize;
    let mut memory_only_total = 0usize;
    let mut without_data_filter = 0usize;
    let mut without_memory_filter = 0usize;
    let mut scope_excluded = 0usize;

    struct Enriched<'a> {
        act: &'a ActivityView,
        source: &'a str,
        target: &'a str,
        ev_count: usize,
        ev_tables: &'a BTreeSet<String>,
        badges: Vec<&'static str>,
        has_data: bool,
        runtime_family: Option<&'a str>,
        subj_pod_name: Option<&'a str>,
        obj_pod_name: Option<&'a str>,
        subj_proc: Option<&'a ProcessView>,
        obj_proc: Option<&'a ProcessView>,
    }

    let mut scope_candidates: Vec<Enriched<'_>> = Vec::new();

    for (act, (source, target)) in all_activities.iter().zip(&index.endpoints) {
        if !c.matches_node(f, &act.node_id) {
            continue;
        }
        if f.entity_id.as_ref().is_some_and(|id| match f.entity_side {
            Some(EntitySide::Subject) => id != source,
            Some(EntitySide::Object) => id != target,
            None => id != source && id != target,
        }) {
            continue;
        }
        let subj_proc = if act.subject_kind == "process" {
            proc_by_key.get(&(act.node_id.as_str(), act.subject_id.as_str())).copied()
        } else {
            None
        };
        let dst_node = act.dst_node_id.as_deref().unwrap_or(&act.node_id);
        let obj_proc = if act.object_kind == "process" {
            proc_by_key.get(&(dst_node, act.object_id.as_str())).copied()
        } else {
            None
        };
        let subj_pod_uid = act
            .subject_pod_uid
            .as_deref()
            .or_else(|| subj_proc.and_then(|p| p.pod_uid.as_deref()));
        let obj_pod_uid = act
            .object_pod_uid
            .as_deref()
            .or_else(|| obj_proc.and_then(|p| p.pod_uid.as_deref()));
        let subj_pod_name = subj_pod_uid
            .and_then(|u| pod_name_by_uid.get(u).copied())
            .or_else(|| subj_proc.and_then(|p| p.pod_name.as_deref()));
        let obj_pod_name = obj_pod_uid
            .and_then(|u| pod_name_by_uid.get(u).copied())
            .or_else(|| obj_proc.and_then(|p| p.pod_name.as_deref()));

        // Collect pod/process facet selectors before verb/temporal narrowings
        if let Some(uid) = subj_pod_uid {
            available_pods.entry(uid).or_insert_with(|| {
                json!({
                    "pod_uid": uid,
                    "pod_name": subj_pod_name.unwrap_or(uid),
                    "node_id": act.node_id,
                    "node_name": c.node_name(&act.node_id)
                })
            });
        }
        if let Some(uid) = obj_pod_uid {
            available_pods.entry(uid).or_insert_with(|| {
                json!({
                    "pod_uid": uid,
                    "pod_name": obj_pod_name.unwrap_or(uid),
                    "node_id": dst_node,
                    "node_name": c.node_name(dst_node)
                })
            });
        }
        if let Some(ref wanted_pod) = f.pod_uid {
            if subj_pod_uid != Some(wanted_pod.as_str()) && obj_pod_uid != Some(wanted_pod.as_str()) {
                continue;
            }
        }
        for pm in [subj_proc, obj_proc].into_iter().flatten() {
            let key = (c.node_id(&pm.node_id), pm.process_key.as_str());
            available_procs.entry(key).or_insert_with(|| {
                json!({
                    "process_id": c.process_id(pm),
                    "process_key": pm.process_key,
                    "comm": pm.comm,
                    "host_pid": pm.host_pid,
                    "pod_uid": pm.pod_uid,
                    "pod_name": pm.pod_name,
                    "node_id": pm.node_id,
                    "node_name": c.node_name(&pm.node_id),
                    "runtime_family": pm.runtime_family
                })
            });
        }

        if let Some(ref wp) = wanted_process {
            let matches_subj = subj_proc.is_some_and(|p| {
                p.node_id == wp.node_id && p.process_key == wp.process_key
            });
            let matches_obj = obj_proc.is_some_and(|p| {
                p.node_id == wp.node_id && p.process_key == wp.process_key
            });
            if !matches_subj && !matches_obj {
                continue;
            }
        }

        let (ev_count, ev_set) = ev_index.get(&act.activity_id).unwrap_or(&empty_evidence);
        let rt_family = subj_proc
            .and_then(|p| p.runtime_family.as_deref())
            .or_else(|| obj_proc.and_then(|p| p.runtime_family.as_deref()));
        let has_data = index.recovered_bytes(act).is_some_and(|n| n > 0);
        let badges = objective_memory_badges(act, ev_set, rt_family, has_data);

        let shim_subject = subj_proc.is_some_and(|p| {
            p.comm == "containerd-shim" || p.comm.starts_with("containerd-shim-")
        });
        let routine_shim_start = shim_subject
            && act.verb == "start"
            && act.object_kind == "process"
            && act.basis == "container_namespace_start";
        let hidden_by_default = scope == "focus" && routine_shim_start;
        let observed_shim_activity =
            shim_subject && matches!(activity_certainty(act), "observed" | "confirmed");

        // Classify starts in the focused scope so they can appear in its start filter.
        // - `focus`: Pod-associated, data-bearing, memory-specific, or observed shim activity.
        // - `memory_only`: Strictly activities carrying objective memory-only differentiators.
        // - `all`: Every row in `activities`.
        let in_scope = match scope {
            "all" => true,
            "memory_only" => !badges.is_empty(),
            _ => {
                let pod_involved = subj_pod_uid.is_some() || obj_pod_uid.is_some();
                pod_involved || has_data || !badges.is_empty() || observed_shim_activity
                    || routine_shim_start
            }
        };
        let verb_ok = (!hidden_by_default || show_shim_starts)
            && wanted_verbs.as_ref().is_none_or(|v| v.contains(&act.verb));
        let state_ok = f.temporal_state.as_ref().is_none_or(|s| s == &act.temporal_state);
        let data_ok = f.with_data_only != Some(true) || has_data;
        let memory_ok = f.memory_only != Some(true) || !badges.is_empty();
        // Count only activities that would be visible after changing this view alone.
        if !in_scope && !(verb_ok && state_ok && data_ok && memory_ok) {
            continue;
        }

        if let Some(ref q) = search_q {
            let hit = act.subject_label.to_ascii_lowercase().contains(q)
                || act.object_label.to_ascii_lowercase().contains(q)
                || act.verb.to_ascii_lowercase().contains(q)
                || act.basis.to_ascii_lowercase().contains(q)
                || act
                    .data_preview
                    .as_deref()
                    .is_some_and(|s| s.to_ascii_lowercase().contains(q))
                || subj_pod_name.is_some_and(|s| s.to_ascii_lowercase().contains(q))
                || obj_pod_name.is_some_and(|s| s.to_ascii_lowercase().contains(q))
                || badges.iter().any(|b| b.to_ascii_lowercase().contains(q));
            if !hit {
                let Some(sha) = act.content_sha256.as_deref() else { continue };
                let matched = match payload_matches.entry(sha) {
                    std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
                    std::collections::hash_map::Entry::Vacant(entry) => {
                        let found = read_blob_by_hex(c.reader.connection(), sha)?.is_some_and(|(_, mut bytes)| {
                            bytes.make_ascii_lowercase();
                            text_finder.as_ref().is_some_and(|finder| finder.find(&bytes).is_some())
                        });
                        *entry.insert(found)
                    }
                };
                if !matched { continue; }
            }
        }

        if !in_scope {
            scope_excluded += 1;
            continue;
        }
        // Each facet varies its own dimension and respects all other selections.
        if verb_ok && data_ok && memory_ok {
            if let Some(cnt) = temporal_totals.get_mut(act.temporal_state.as_str()) {
                *cnt += 1;
            }
        }
        if verb_ok && state_ok && memory_ok {
            without_data_filter += 1;
            with_data_total += usize::from(has_data);
        }
        if verb_ok && state_ok && data_ok {
            without_memory_filter += 1;
            memory_only_total += usize::from(!badges.is_empty());
        }
        if !(state_ok && data_ok && memory_ok) {
            continue;
        }

        // The verb controls preserve all other active filters when switching or clearing a verb.
        verb_filter_total += usize::from(!hidden_by_default);
        if let Some(cnt) = verb_totals.get_mut(act.verb.as_str()) {
            *cnt += 1;
        }
        if hidden_by_default && wanted_verbs.is_none() {
            scope_excluded += 1;
        }
        if !verb_ok { continue; }
        for (entity, pod, is_target) in [(source, subj_pod_uid, false), (target, obj_pod_uid, true)] {
            let total = node_totals.entry(entity).or_insert(NodeSummary {
                count: 0, pod, has_memory_evidence: false,
            });
            if !is_target || source != target { total.count += 1; }
            if total.pod != pod { total.pod = None; }
            total.has_memory_evidence |= !badges.is_empty();
        }

        scope_candidates.push(Enriched {
            act,
            source,
            target,
            ev_count: *ev_count,
            ev_tables: ev_set,
            badges,
            has_data,
            runtime_family: rt_family,
            subj_pod_name,
            obj_pod_name,
            subj_proc,
            obj_proc,
        });
    }

    let temporal_rank = |s: &str| match s {
        "residual" => 0u8,
        "retained" => 1u8,
        "in_progress" => 2u8,
        _ => 3u8,
    };
    let rank = |e: &Enriched<'_>| (
        !e.has_data,
        e.badges.is_empty(),
        e.act.subject_pod_uid.is_none() && e.act.object_pod_uid.is_none(),
        temporal_rank(&e.act.temporal_state),
        e.act.order_ns.unwrap_or(i64::MAX),
        e.act.activity_id,
    );

    let total_matched = scope_candidates.len();
    let limit = f.limit.unwrap_or(120).min(500);
    let offset = f.offset.unwrap_or(0);
    let start = offset.min(total_matched);
    let end = start.saturating_add(limit).min(total_matched);
    // The unique activity ID breaks ties, so partitioning selects exactly the same page as a full sort.
    if start < end {
        if end < total_matched {
            scope_candidates.select_nth_unstable_by_key(end, rank);
        }
        if start > 0 {
            scope_candidates[..end].select_nth_unstable_by_key(start, rank);
        }
    }
    let slice = &mut scope_candidates[start..end];
    slice.sort_unstable_by_key(rank);

    let mut nodes_map: BTreeMap<String, Value> = BTreeMap::new();
    let mut edges: Vec<Value> = Vec::with_capacity(slice.len());

    for item in slice {
        let a = item.act;
        let dst_node = a.dst_node_id.as_deref().unwrap_or(&a.node_id);
        let src_id = item.source;
        let dst_id = item.target;
        let src = &node_totals[src_id];
        let dst = &node_totals[dst_id];
        nodes_map.entry(src_id.to_owned()).or_insert_with(|| {
            json!({
                "id": src_id,
                "kind": a.subject_kind,
                "raw_id": a.subject_id,
                "label": a.subject_label,
                "node_id": a.node_id,
                "node_name": c.node_name(&a.node_id),
                "pod_uid": src.pod,
                "pod_name": src.pod.and(item.subj_pod_name),
                "process_id": item.subj_proc.map(|p| c.process_id(p)),
                "runtime_family": item.subj_proc.and_then(|p| p.runtime_family.as_deref()),
                "lifecycle": item.subj_proc.map(|p| p.lifecycle.as_str()),
                "activity_count": src.count,
                "memory_only": src.has_memory_evidence
            })
        });

        nodes_map.entry(dst_id.to_owned()).or_insert_with(|| {
            json!({
                "id": dst_id,
                "kind": a.object_kind,
                "raw_id": a.object_id,
                "label": a.object_label,
                "node_id": dst_node,
                "node_name": c.node_name(dst_node),
                "pod_uid": dst.pod,
                "pod_name": dst.pod.and(item.obj_pod_name),
                "process_id": item.obj_proc.map(|p| c.process_id(p)),
                "runtime_family": item.obj_proc.and_then(|p| p.runtime_family.as_deref()),
                "lifecycle": item.obj_proc.map(|p| p.lifecycle.as_str()),
                "activity_count": dst.count,
                "memory_only": dst.has_memory_evidence
            })
        });

        edges.push(json!({
            "activity_id": a.activity_id,
            "source": src_id,
            "target": dst_id,
            "subject_kind": a.subject_kind,
            "subject_label": a.subject_label,
            "subject_process_id": item.subj_proc.map(|p| c.process_id(p)),
            "subject_pod_uid": a.subject_pod_uid,
            "subject_pod_name": item.subj_pod_name,
            "verb": a.verb,
            "object_kind": a.object_kind,
            "object_label": a.object_label,
            "object_process_id": item.obj_proc.map(|p| c.process_id(p)),
            "object_pod_uid": a.object_pod_uid,
            "object_pod_name": item.obj_pod_name,
            "temporal_state": a.temporal_state,
            "certainty": activity_certainty(a),
            "basis": a.basis,
            "order_ns": a.order_ns,
            "time_basis": a.time_basis,
            "node_id": a.node_id,
            "node_name": c.node_name(&a.node_id),
            "dst_node_id": a.dst_node_id,
            "has_data": item.has_data,
            "data_bytes": a.data_bytes,
            "recovered_bytes": index.recovered_bytes(a),
            "traffic_bytes": traffic_bytes(a),
            "file_position": a.detail_json.get("f_pos"),
            "data_preview": a.data_preview,
            "content_sha256": a.content_sha256,
            "session_id": a.session_id,
            "data_buffer_id": a.data_buffer_id,
            "memory_badges": item.badges,
            "evidence_count": item.ev_count,
            "evidence_tables": item.ev_tables,
            "runtime_family": item.runtime_family
        }));
    }

    let mut pods_vec: Vec<Value> = available_pods.into_values().collect();
    pods_vec.sort_by(|a, b| a["pod_name"].as_str().cmp(&b["pod_name"].as_str()));
    let mut procs_vec: Vec<Value> = available_procs.into_values().collect();
    procs_vec.sort_by(|a, b| {
        a["pod_name"]
            .is_null()
            .cmp(&b["pod_name"].is_null())
            .then_with(|| a["comm"].as_str().cmp(&b["comm"].as_str()))
            .then_with(|| a["host_pid"].as_i64().cmp(&b["host_pid"].as_i64()))
            .then_with(|| a["process_id"].as_str().cmp(&b["process_id"].as_str()))
    });

    Ok(json!({
        "status": "available",
        "scope": scope,
        "summary": {
            "total_all": total_all,
            "total_matched": total_matched,
            "scope_excluded": scope_excluded,
            "verb_filter_total": verb_filter_total,
            "temporal": temporal_totals,
            "verbs": verb_totals,
            "with_data_count": with_data_total,
            "memory_only_count": memory_only_total,
            "without_data_filter": without_data_filter,
            "without_memory_filter": without_memory_filter,
            "available_pods": pods_vec,
            "available_processes": procs_vec
        },
        "nodes": nodes_map.into_values().collect::<Vec<_>>(),
        "edges": edges,
        "total": total_matched,
        "limit": limit,
        "offset": offset
    }))
}

/// `GET /api/v1/provenance/activities/{id}`
pub fn activity_detail(c: &Catalog, _: &Filters, id: Option<&str>) -> ApiResult {
    let raw = repository::selected(id)?;
    let activity_id: i64 = raw.parse().map_err(|_| ApiError::Invalid)?;

    let index = &c.shared.provenance_index;
    let row = index.row_by_id.get(&activity_id).ok_or(ApiError::Missing)?;
    let act = &c.activities()[*row];

    let evidence = c
        .reader
        .activity_evidence(&all(), Some(activity_id), None)?
        .items;
    let ev_tables: BTreeSet<String> = evidence.iter().map(|e| e.source_table.clone()).collect();

    let procs = c.processes()?;
    let subj_proc = (act.subject_kind == "process")
        .then(|| {
            procs
                .iter()
                .find(|p| p.node_id == act.node_id && p.process_key == act.subject_id)
        })
        .flatten();
    let dst_node = act.dst_node_id.as_deref().unwrap_or(&act.node_id);
    let obj_proc = (act.object_kind == "process")
        .then(|| {
            procs
                .iter()
                .find(|p| p.node_id == dst_node && p.process_key == act.object_id)
        })
        .flatten();

    let rt_family = subj_proc
        .and_then(|p| p.runtime_family.as_deref())
        .or_else(|| obj_proc.and_then(|p| p.runtime_family.as_deref()));
    let recovered_bytes = index.recovered_bytes(act);
    let has_data = recovered_bytes.is_some_and(|n| n > 0);
    let badges = objective_memory_badges(act, &ev_tables, rt_family, has_data);

    // Enrich `detail_json.evidence_chain.code_units` with clickable dashboard `function_id` & `target_id`
    let mut detail = act.detail_json.clone();
    let target_for_links = subj_proc
        .and_then(|p| p.target_id.as_deref().map(|t| (p.node_id.as_str(), t)))
        .or_else(|| obj_proc.and_then(|p| p.target_id.as_deref().map(|t| (p.node_id.as_str(), t))));
    if let (Some((nid, raw_tid)), Some(units)) = (
        target_for_links,
        detail
            .pointer_mut("/evidence_chain/code_units")
            .and_then(Value::as_array_mut),
    ) {
        let scoped_tid = scoped_target_id(nid, raw_tid);
        for u in units {
            if let Some(uid) = u.get("unit_id").and_then(Value::as_str) {
                u["function_id"] = json!(function_id(nid, raw_tid, uid));
                u["target_id"] = json!(scoped_tid);
            }
        }
    }

    // Inline recovered payload bytes from `content_blobs` (up to 4096 bytes)
    let payload = if let Some(ref sha) = act.content_sha256 {
        c.reader
            .read_bytes_by_sha256(sha, 0, 4096, "raw", true)
            .ok()
            .map(|b| {
                let raw = b.raw_bytes.unwrap_or_default();
                json!({
                    "sha256": sha,
                    "encoding": b.encoding,
                    "raw_length": b.total_length,
                    "returned_length": raw.len(),
                    "truncated": raw.len() < b.total_length,
                    "utf8": format_utf8_preview(&raw),
                    "hex": format_hex_dump(&raw, 0)
                })
            })
    } else {
        None
    };

    // Resolve session / buffer metadata when referenced
    let session = if let Some(ref sid) = act.session_id {
        c.reader
            .connection()
            .query_row(
                "SELECT protocol, direction, source_kind, local_endpoint, remote_endpoint,
                        method, host_header, path_or_uri, status_code, tls_sni, tls_cipher,
                        decrypted, byte_length, detail_json
                 FROM sessions WHERE session_id = ?1",
                [sid],
                |r| {
                    let sdetail_raw: Option<String> = r.get(13)?;
                    let sdetail: Value = sdetail_raw
                        .as_deref()
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_else(|| json!({}));
                    Ok(json!({
                        "session_id": sid,
                        "protocol": r.get::<_, String>(0)?,
                        "direction": r.get::<_, String>(1)?,
                        "source_kind": r.get::<_, String>(2)?,
                        "local_endpoint": r.get::<_, Option<String>>(3)?,
                        "remote_endpoint": r.get::<_, Option<String>>(4)?,
                        "method": r.get::<_, Option<String>>(5)?,
                        "host_header": r.get::<_, Option<String>>(6)?,
                        "path_or_uri": r.get::<_, Option<String>>(7)?,
                        "status_code": r.get::<_, Option<i64>>(8)?,
                        "tls_sni": r.get::<_, Option<String>>(9)?,
                        "tls_cipher": r.get::<_, Option<String>>(10)?,
                        "decrypted": r.get::<_, i64>(11)? != 0,
                        "byte_length": r.get::<_, i64>(12)?,
                        "headers": sdetail.get("headers").cloned().unwrap_or(Value::Null),
                        "body": sdetail.get("body").cloned().unwrap_or(Value::Null)
                    }))
                },
            )
            .ok()
    } else {
        None
    };

    Ok(json!({
        "activity_id": act.activity_id,
        "node_id": act.node_id,
        "node_name": c.node_name(&act.node_id),
        "dst_node_id": act.dst_node_id,
        "subject_kind": act.subject_kind,
        "subject_id": act.subject_id,
        "subject_label": act.subject_label,
        "subject_process_id": subj_proc.map(|p| c.process_id(p)),
        "subject_pod_uid": act.subject_pod_uid,
        "verb": act.verb,
        "object_kind": act.object_kind,
        "object_id": act.object_id,
        "object_label": act.object_label,
        "object_process_id": obj_proc.map(|p| c.process_id(p)),
        "object_pod_uid": act.object_pod_uid,
        "temporal_state": act.temporal_state,
        "certainty": activity_certainty(act),
        "basis": act.basis,
        "order_ns": act.order_ns,
        "time_basis": act.time_basis,
        "has_data": has_data,
        "recovered_bytes": recovered_bytes,
        "traffic_bytes": traffic_bytes(act),
        "file_position": act.detail_json.get("f_pos"),
        "data_bytes": act.data_bytes,
        "data_preview": act.data_preview,
        "content_sha256": act.content_sha256,
        "session": session,
        "memory_badges": badges,
        "runtime_family": rt_family,
        "detail": detail,
        "evidence": evidence,
        "payload": payload
    }))
}

/// `GET /api/v1/bytes/{sha256}` — bounded raw blob viewer without original dumps
pub fn bytes(c: &Catalog, f: &Filters, sha256: Option<&str>) -> ApiResult {
    let sha = repository::selected(sha256)?;
    if sha.len() < 8 || sha.len() > 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::Invalid);
    }
    let offset = f.byte_offset.unwrap_or(0);
    let length = f.byte_length.unwrap_or(4096).clamp(1, 65536);
    let view = c
        .reader
        .read_bytes_by_sha256(sha, offset, length, "raw", true)
        .map_err(|_| ApiError::Missing)?;
    let raw = view.raw_bytes.unwrap_or_default();
    Ok(json!({
        "sha256": view.sha256.unwrap_or_else(|| sha.to_string()),
        "encoding": view.encoding,
        "total_length": view.total_length,
        "offset": view.offset,
        "returned_length": raw.len(),
        "truncated": view.offset.saturating_add(raw.len()) < view.total_length,
        "utf8": format_utf8_preview(&raw),
        "hex": format_hex_dump(&raw, view.offset)
    }))
}

/// Compatibility endpoint `GET /api/v1/provenance/requests` backed by v13 `sessions`.
pub fn requests(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let qf = QueryFilter {
        node: f.node.clone(),
        pod: f.pod_uid.clone(),
        limit: Some(0),
        ..Default::default()
    };
    let sessions = c
        .reader
        .sessions(&qf, None, None, None, None, false, None)?
        .items;
    let items: Vec<Value> = sessions
        .into_iter()
        .filter(|s| s.method.is_some() || s.path_or_uri.is_some() || s.decrypted)
        .map(|s| {
            json!({
                "id": s.session_id,
                "record_id": s.session_id,
                "node_id": s.node_id,
                "node_name": c.node_name(&s.node_id),
                "process_id": s.process_key.as_deref().map(|pk| c.process_id_parts(&s.node_id, pk)),
                "host_pid": s.host_pid,
                "comm": s.comm,
                "pod_uid": s.pod_uid,
                "pod_name": s.pod_name,
                "pod_namespace": s.pod_namespace,
                "method": s.method,
                "path": s.path_or_uri,
                "protocol": s.protocol,
                "request_state": match s.temporal_state.as_str() {
                    "in_progress" => "current",
                    "retained" | "residual" => "not_current",
                    _ => "unknown"
                },
                "fd": s.fd,
                "socket_address": s.sock_addr,
                "local_endpoint": s.local_endpoint,
                "remote_endpoint": s.remote_endpoint,
                "decrypted": s.decrypted,
                "preview_text": s.preview_text,
                "content_sha256": s.content_sha256
            })
        })
        .collect();
    let mut page = f.page(items);
    page["status"] = json!("available");
    Ok(page)
}

/// Compatibility endpoint `GET /api/v1/provenance/activity` backed by v13 `activities`.
pub fn activity(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let mut page = graph(c, f, None)?;
    let items = page["edges"].take();
    Ok(json!({
        "status": "available",
        "items": items,
        "total": page["total"],
        "limit": page["limit"],
        "offset": page["offset"]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn memory_badges_are_strictly_derived_from_objective_basis_and_evidence() {
        let act = ActivityView {
            activity_id: 1,
            node_id: "n1".into(),
            dst_node_id: None,
            subject_kind: "process".into(),
            subject_id: "100:1".into(),
            subject_label: "worker (pid=100)".into(),
            subject_pod_uid: Some("pod-1".into()),
            verb: "send".into(),
            object_kind: "socket".into(),
            object_id: "0x1".into(),
            object_label: "tcp:10.0.0.1:443".into(),
            object_pod_uid: None,
            temporal_state: "residual".into(),
            certainty: "observed".into(),
            basis: "session:tls:runtime_tls_decrypted_core_buf".into(),
            order_ns: None,
            time_basis: None,
            data_buffer_id: None,
            session_id: Some("s1".into()),
            content_sha256: Some("abcd1234".into()),
            data_bytes: Some(128),
            data_preview: Some("GET / HTTP/1.1".into()),
            detail_json: json!({"decrypted": true}),
            evidence: vec![],
        };
        let tables = BTreeSet::from([
            "goroutines".to_string(),
            "code_units".to_string(),
            "sockets".to_string(),
        ]);
        let badges = objective_memory_badges(&act, &tables, Some("go"), true);
        assert!(badges.contains(&"TLS Decrypted"));
        assert!(badges.contains(&"Go Stack"));
    }

    #[test]
    fn hex_dump_and_utf8_preview_sanitize_control_chars() {
        let sample = b"GET /\x1b[31m\n";
        let utf8 = format_utf8_preview(sample);
        assert!(utf8.contains("\\x1b[31m"));
        assert!(!utf8.contains('\x1b'));
        let hex = format_hex_dump(sample, 0);
        assert!(hex.starts_with("00000000  47 45 54 20"));
    }

    fn legacy_activity(id: i64, verb: &str, kind: &str, basis: &str) -> ActivityView {
        serde_json::from_value(json!({
            "activity_id": id, "node_id": "n1", "subject_kind": "process",
            "subject_id": "p", "subject_label": "worker", "verb": verb,
            "object_kind": kind, "object_id": "/lib/shared.so", "object_label": "shared.so",
            "temporal_state": "retained", "certainty": "observed", "basis": basis,
            "detail_json": {}, "evidence": []
        }))
        .unwrap()
    }

    #[test]
    fn legacy_delete_and_socket_filter_keep_their_evidence_meaning() {
        for basis in ["unlinked_file_in_page_cache", "unlinked_open_file"] {
            let a = legacy_activity(1, "delete", "file", basis);
            assert_eq!(activity_certainty(&a), "derived");
        }
        let active = legacy_activity(2, "delete", "file", "active_syscall:unlink");
        assert_eq!(activity_certainty(&active), "observed");
        let attach = legacy_activity(3, "attach", "socket", "socket_sk_filter:cbpf");
        let mut tables = BTreeSet::from(["sockets".into()]);
        assert!(objective_memory_badges(&attach, &tables, None, false).is_empty());
        tables.insert("socket_filters".into());
        assert_eq!(
            objective_memory_badges(&attach, &tables, None, false),
            ["cBPF Socket Filter"]
        );
    }

    #[test]
    fn legacy_loads_share_a_node_only_for_unambiguous_vma_evidence() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(rrudrok_storage_v13::SCHEMA_V13).unwrap();
        // The current writer schema excludes legacy load activities. Supply the decoded views below.
        db.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
        for (start, inode) in [(1u64, 80u64), (2, 80), (3, 90), (4, 0)] {
            db.execute(
                "INSERT INTO vmas(node_id,process_key,start_va_be,end_va_be,perms,path,inode_addr_be)
                 VALUES ('n1','p',?1,?2,'r-xp','/lib/shared.so',?3)",
                params![start.to_be_bytes(), (start + 1).to_be_bytes(), inode.to_be_bytes()],
            )
            .unwrap();
        }
        let evidence = [
            (1, 0, 1u64), (2, 0, 2), (3, 0, 3),
            (4, 0, 1), (4, 1, 3),  // conflicting inodes
            (5, 0, 4),             // zero inode
            (6, 0, 1), (6, 1, 99), // missing second mapping
        ];
        for (id, ordinal, start) in evidence {
            db.execute(
                "INSERT INTO activity_evidence(activity_id,ordinal,source_table,source_key,node_id,address_be)
                 VALUES (?1,?2,'vmas','mapping','n1',?3)",
                params![id, ordinal, start.to_be_bytes()],
            )
            .unwrap();
        }
        let activities: Vec<_> = (1..=7)
            .map(|id| legacy_activity(id, "load", "library", "exec_file_vma"))
            .collect();
        let index = GraphIndex::load(&db, &activities).unwrap();
        assert_eq!(index.endpoints[index.row_by_id[&1]].1, index.endpoints[index.row_by_id[&2]].1);
        let targets: BTreeSet<_> = activities.iter()
            .map(|a| &index.endpoints[index.row_by_id[&a.activity_id]].1)
            .collect();
        assert_eq!(targets.len(), 6);
    }

    #[test]
    fn unknown_subjects_and_unresolved_files_keep_separate_identities() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(rrudrok_storage_v13::SCHEMA_V13).unwrap();
        let activity = |id: i64, uid: &str| -> ActivityView {
            serde_json::from_value(json!({
                "activity_id": id, "node_id": "n1", "subject_kind": "unknown",
                "subject_id": format!("pod:{uid}"), "subject_label": uid, "subject_pod_uid": uid,
                "verb": "write", "object_kind": "file", "object_id": "/tmp/shared-name",
                "object_label": "/tmp/shared-name", "object_pod_uid": uid,
                "temporal_state": "retained", "basis": "open_file_wronly_fpos_gt_0",
                "certainty": "observed", "data_bytes": 80, "data_preview": "metadata",
                "detail_json": {"f_pos": 80}, "evidence": []
            })).unwrap()
        };
        let activities = [activity(1, "a"), activity(2, "b"), activity(3, "a")];
        let index = GraphIndex::load(&db, &activities).unwrap();
        assert_ne!(index.endpoints[index.row_by_id[&1]].0, index.endpoints[index.row_by_id[&2]].0);
        assert_eq!(index.endpoints[index.row_by_id[&1]].0, index.endpoints[index.row_by_id[&3]].0);
        assert_ne!(index.endpoints[index.row_by_id[&1]].1, index.endpoints[index.row_by_id[&2]].1);
        assert_eq!(index.recovered_bytes(&activities[0]), None);
        assert_eq!(activity_certainty(&activities[0]), "derived");
    }

    #[test]
    fn verify_all_v13_handlers_on_real_bundles_when_env_set() {
        let Ok(root) = std::env::var("RRUDROK_VERIFY_BUNDLES_DIR") else {
            return;
        };
        use crate::{config::Config, ioc_reader, memory};
        use clap::Parser;
        use sha2::{Digest, Sha256};
        use std::path::PathBuf;

        let mut dirs: Vec<PathBuf> = std::fs::read_dir(&root)
            .expect("read bundles dir")
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.join("analysis.db").is_file())
            .collect();
        dirs.sort();
        assert!(!dirs.is_empty(), "expected at least one v13 bundle in {root}");

        for dir in dirs {
            let db_path = dir.join("analysis.db");
            let sha_before = hex::encode(Sha256::digest(std::fs::read(&db_path).unwrap()));
            let cfg = Config::parse_from([
                "rrudrok-dashboard",
                "--case-dir",
                dir.to_str().unwrap(),
            ])
            .resolve()
            .expect("resolve config");
            let cat = Catalog::open(&cfg).expect("open v13 catalog");
            let empty = Filters::default();

            // 1. Core tabs: case, workloads, processes, network, memory, indicators
            let case = repository::case(&cat, &empty, None).expect("case");
            assert_eq!(case["schema_version"], 13);
            let wl = repository::workloads(&cat, &empty, None).expect("workloads");
            assert!(wl["items"].is_array());
            let procs = repository::processes(&cat, &empty, None).expect("processes");
            assert!(procs["total"].as_u64().unwrap() > 0);
            let _ = memory::overview(&cat, &empty, None).expect("mem overview");
            let _ = memory::resources(&cat, &empty, None).expect("mem resources");
            let _ = memory::filters(&cat, &empty, None).expect("mem filters");
            let _ = memory::threads(&cat, &empty, None).expect("mem threads");
            let _ = memory::stacks(&cat, &empty, None).expect("mem stacks");
            let _ = ioc_reader::indicators(&cat, &empty, None).expect("indicators");

            // 2. CFG / Pseudocode on first process with code_units
            if let Some(target_proc) = procs["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["cfg_units"].as_u64().unwrap_or(0) > 0)
            {
                let tid = target_proc["target_id"].as_str().unwrap().to_string();
                let fns = repository::functions(
                    &cat,
                    &Filters {
                        target_id: Some(tid.clone()),
                        limit: Some(5),
                        ..Default::default()
                    },
                    None,
                )
                .expect("functions");
                if let Some(fid) = fns["items"][0]["id"].as_str() {
                    let _ = repository::function(
                        &cat,
                        &Filters {
                            target_id: Some(tid.clone()),
                            view: Some("cfg".into()),
                            ..Default::default()
                        },
                        Some(fid),
                    )
                    .expect("function cfg");
                    let _ = repository::function(
                        &cat,
                        &Filters {
                            target_id: Some(tid),
                            view: Some("pseudocode".into()),
                            ..Default::default()
                        },
                        Some(fid),
                    )
                    .expect("function pseudocode");
                }
            }

            // 3. Provenance Graph across focus / memory_only / all + Activity Detail + Bytes
            for scope in ["focus", "memory_only", "all"] {
                let g = graph(
                    &cat,
                    &Filters {
                        provenance_scope: Some(scope.into()),
                        limit: Some(80),
                        ..Default::default()
                    },
                    None,
                )
                .expect("provenance graph");
                assert_eq!(g["status"], "available");
                assert_eq!(
                    g["total"].as_u64().unwrap() + g["summary"]["scope_excluded"].as_u64().unwrap(),
                    g["summary"]["total_all"].as_u64().unwrap(),
                    "scope {scope} should account for every saved activity"
                );
                assert!(g["nodes"].is_array());
                assert!(g["edges"].is_array());
                if let Some(edge) = g["edges"].as_array().unwrap().first() {
                    for (side, endpoint) in [
                        (EntitySide::Subject, "source"),
                        (EntitySide::Object, "target"),
                    ] {
                        let scoped = graph(
                            &cat,
                            &Filters {
                                provenance_scope: Some(scope.into()),
                                entity_id: Some(edge[endpoint].as_str().unwrap().into()),
                                entity_side: Some(side),
                                limit: Some(1),
                                ..Default::default()
                            },
                            None,
                        )
                        .unwrap();
                        assert_eq!(scoped["edges"][0][endpoint], edge[endpoint]);
                    }
                }
                if let Some(node) = g["nodes"].as_array().unwrap().first() {
                    let focused = graph(&cat, &Filters {
                        provenance_scope: Some(scope.into()),
                        entity_id: Some(node["id"].as_str().unwrap().into()),
                        limit: Some(1),
                        ..Default::default()
                    }, None).unwrap();
                    assert_eq!(node["activity_count"], focused["total"]);
                    let edge = &focused["edges"][0];
                    assert!(edge["source"] == node["id"] || edge["target"] == node["id"]);
                }
                if scope == "focus" {
                    let edges = g["edges"].as_array().unwrap();
                    assert!(!edges.is_empty(), "expected non-empty focus graph for {}", dir.display());
                    // Inspect first data-bearing edge + first edge
                    let sample = edges
                        .iter()
                        .find(|e| e["content_sha256"].is_string())
                        .unwrap_or(&edges[0]);
                    let aid = sample["activity_id"].as_i64().unwrap().to_string();
                    let det = activity_detail(&cat, &empty, Some(&aid)).expect("activity detail");
                    assert!(!det["evidence"].as_array().unwrap().is_empty());
                    if let Some(sha) = det["content_sha256"].as_str() {
                        assert!(det["payload"]["utf8"].is_string());
                        assert!(det["payload"]["hex"].is_string());
                        let blob = bytes(
                            &cat,
                            &Filters {
                                byte_offset: Some(0),
                                byte_length: Some(512),
                                ..Default::default()
                            },
                            Some(sha),
                        )
                        .expect("bytes");
                        assert!(blob["returned_length"].as_u64().unwrap() > 0);
                    }
                }
            }

            let _ = requests(&cat, &empty, None).expect("requests compat");
            let _ = activity(&cat, &empty, None).expect("activity compat");

            // 4. Verify read-only SHA-256 invariance & zero WAL/SHM sidecars
            drop(cat);
            let sha_after = hex::encode(Sha256::digest(std::fs::read(&db_path).unwrap()));
            assert_eq!(sha_before, sha_after, "DB mutated for {}", dir.display());
            assert!(!dir.join("analysis.db-wal").exists());
            assert!(!dir.join("analysis.db-shm").exists());
        }
    }
}
