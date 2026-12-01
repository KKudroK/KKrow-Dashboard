//! Schema v13 Provenance Graph, Activity Evidence Inspector, and Standalone Raw Bytes API.
//!
//! Strictly reads pre-materialized `activities`, `activity_evidence`, `content_blobs`,
//! `processes`, `pods`, `sessions`, and `code_units` without heuristic inference or
//! scenario hardcoding.

use crate::{
    repository::{self, all, function_id, scoped_target_id, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage::{ActivityView, ProcessView, QueryFilter};
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const CANONICAL_VERBS: &[&str] = &[
    "spawn",
    "execute",
    "load",
    "open",
    "read",
    "write",
    "listen",
    "connect",
    "accept",
    "send",
    "receive",
    "attach",
    "trace",
    "change_identity",
    "enter",
    "modify",
    "delete",
];

const TEMPORAL_STATES: &[&str] = &["residual", "retained", "in_progress"];
const PROVENANCE_SCOPES: &[&str] = &["focus", "memory_only", "all"];

fn has_recovered_data(a: &ActivityView) -> bool {
    a.content_sha256.is_some()
        || a.data_bytes.is_some_and(|n| n > 0)
        || a.data_preview
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
}

/// Derive strictly objective, tool-independent memory-forensics-only highlight badges
/// purely from stored Schema v13 columns (`basis`, `evidence_tables`, `temporal_state`,
/// `detail_json`). Zero scenario/pod/path hardcoding.
fn objective_memory_badges(
    a: &ActivityView,
    evidence_tables: &BTreeSet<String>,
    runtime_family: Option<&str>,
) -> Vec<&'static str> {
    let mut badges: Vec<&'static str> = Vec::new();
    let basis = a.basis.as_str();

    if basis.contains("tls_decrypted")
        || basis.contains("runtime_tls")
        || a.detail_json
            .get("decrypted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && basis.contains("tls")
    {
        badges.push("TLS Decrypted");
    } else if basis.contains("aead")
        || a.detail_json
            .get("decrypted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        badges.push("AEAD Decrypted");
    }

    if basis.starts_with("unlinked_")
        || basis.contains("memfd")
        || basis.contains("UNLINKED_EXEC")
    {
        badges.push("Unlinked / memfd");
    }
    if basis.starts_with("socket_sk_filter:cbpf") {
        badges.push("cBPF Filter");
    } else if basis.starts_with("socket_sk_filter:ebpf") || basis.starts_with("socket_sk_filter") {
        badges.push("eBPF Filter");
    }
    if basis.starts_with("code_anomaly:") {
        badges.push("Code Anomaly");
    }
    if basis == "task_comm_differs_from_exe" {
        badges.push("Comm Spoof");
    }
    if matches!(
        basis,
        "task_cred_differs_from_real_cred" | "euid_differs_from_uid" | "same_mntns_privilege_gain"
    ) {
        badges.push("Credential Drift");
    }
    if basis.starts_with("container_in_host_init_namespace")
        || basis.starts_with("foreign_pod_namespace")
    {
        badges.push("Host Namespace");
    }
    if basis.starts_with("active_syscall:") || basis.starts_with("elf_thread_syscall:") {
        badges.push("Live Syscall");
    }
    if basis.starts_with("socket_skb:")
        || basis.starts_with("pipe_")
        || basis == "tty_buf"
        || basis == "stdio_buf"
        || basis.contains("kernel_socket_queue")
    {
        badges.push("Kernel Queue");
    }
    if basis.starts_with("runtime_subprocess:") {
        badges.push("Runtime Subprocess");
    }
    if basis.starts_with("runtime_closed_file") {
        badges.push("Closed Handle");
    }
    if basis.starts_with("container_drift:") && !basis.contains("memfd") {
        badges.push("Container Drift");
    }
    if basis == "task_parent_ptrace" {
        badges.push("Ptrace");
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

    if a.temporal_state == "residual" && badges.is_empty() && has_recovered_data(a) {
        badges.push("Residual Payload");
    }

    badges
}

fn node_entity_id(kind: &str, node_id: &str, raw_id: &str) -> String {
    if kind == "unknown" {
        format!("unknown:{node_id}")
    } else {
        format!("{kind}:{node_id}:{raw_id}")
    }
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

/// Load a map from `activity_id -> (evidence_count, distinct source_tables)` in a single scan.
fn load_evidence_index(
    c: &Catalog,
) -> anyhow::Result<HashMap<i64, (usize, BTreeSet<String>)>> {
    let mut map: HashMap<i64, (usize, BTreeSet<String>)> = HashMap::new();
    let mut stmt = c
        .reader
        .connection()
        .prepare("SELECT activity_id, source_table FROM activity_evidence")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let aid: i64 = r.get(0)?;
        let tbl: String = r.get(1)?;
        let entry = map.entry(aid).or_insert_with(|| (0, BTreeSet::new()));
        entry.0 += 1;
        entry.1.insert(tbl);
    }
    Ok(map)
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
    if let Some(ref verbs) = wanted_verbs {
        if verbs.iter().any(|v| !CANONICAL_VERBS.contains(&v.as_str())) {
            return Err(ApiError::Invalid);
        }
    }

    let scope = f.provenance_scope.as_deref().unwrap_or("focus");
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

    let ev_index = load_evidence_index(c)?;
    let all_activities = c
        .reader
        .activities(&all(), None, None, None, None, None, None, None, false, false)?
        .items;
    let total_all = all_activities.len();

    let mut available_pods: BTreeMap<String, Value> = BTreeMap::new();
    let mut available_procs: BTreeMap<String, Value> = BTreeMap::new();
    let mut temporal_totals = BTreeMap::from([
        ("residual", 0usize),
        ("retained", 0usize),
        ("in_progress", 0usize),
    ]);
    let mut verb_totals: BTreeMap<&str, usize> = CANONICAL_VERBS.iter().map(|&v| (v, 0)).collect();
    let mut with_data_total = 0usize;
    let mut memory_only_total = 0usize;

    struct Enriched<'a> {
        act: &'a ActivityView,
        ev_count: usize,
        ev_tables: Vec<String>,
        badges: Vec<&'static str>,
        has_data: bool,
        runtime_family: Option<String>,
        subj_pod_name: Option<String>,
        obj_pod_name: Option<String>,
        subj_proc: Option<&'a ProcessView>,
        obj_proc: Option<&'a ProcessView>,
    }

    let mut scope_candidates: Vec<Enriched<'_>> = Vec::new();

    for act in &all_activities {
        if !c.matches_node(f, &act.node_id) {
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
            .or_else(|| subj_proc.and_then(|p| p.pod_name.as_deref()))
            .map(str::to_string);
        let obj_pod_name = obj_pod_uid
            .and_then(|u| pod_name_by_uid.get(u).copied())
            .or_else(|| obj_proc.and_then(|p| p.pod_name.as_deref()))
            .map(str::to_string);

        // Collect pod/process facet selectors before verb/temporal narrowings
        if let Some(uid) = subj_pod_uid {
            available_pods.entry(uid.to_string()).or_insert_with(|| {
                json!({
                    "pod_uid": uid,
                    "pod_name": subj_pod_name.as_deref().unwrap_or(uid),
                    "node_id": act.node_id,
                    "node_name": c.node_name(&act.node_id)
                })
            });
        }
        if let Some(uid) = obj_pod_uid {
            available_pods.entry(uid.to_string()).or_insert_with(|| {
                json!({
                    "pod_uid": uid,
                    "pod_name": obj_pod_name.as_deref().unwrap_or(uid),
                    "node_id": dst_node,
                    "node_name": c.node_name(dst_node)
                })
            });
        }
        for pm in [subj_proc, obj_proc].into_iter().flatten() {
            let pid_hash = c.process_id(pm);
            available_procs.entry(pid_hash.clone()).or_insert_with(|| {
                json!({
                    "process_id": pid_hash,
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

        if let Some(ref wanted_pod) = f.pod_uid {
            if subj_pod_uid != Some(wanted_pod.as_str())
                && obj_pod_uid != Some(wanted_pod.as_str())
            {
                continue;
            }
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

        let (ev_count, ev_set) = ev_index
            .get(&act.activity_id)
            .map(|(n, s)| (*n, s.clone()))
            .unwrap_or_else(|| (0, BTreeSet::new()));
        let rt_family = subj_proc
            .and_then(|p| p.runtime_family.as_deref())
            .or_else(|| obj_proc.and_then(|p| p.runtime_family.as_deref()))
            .map(str::to_string);
        let badges = objective_memory_badges(act, &ev_set, rt_family.as_deref());
        let has_data = has_recovered_data(act);

        // Generic structural scope filter (zero scenario/pod/path hardcoding):
        // - `focus`: Pod-associated or data-bearing or high-signal runtime/kernel changes
        //   (excluding bare host-daemon `.so` VMAs and unattributed host dcache deletes).
        // - `memory_only`: Strictly activities carrying objective memory-only differentiators.
        // - `all`: Every row in `activities`.
        let in_scope = match scope {
            "all" => true,
            "memory_only" => !badges.is_empty(),
            _ => {
                let pod_involved = subj_pod_uid.is_some() || obj_pod_uid.is_some();
                let is_host_lib_load = act.verb == "load" && !pod_involved;
                let is_unattributed_delete =
                    act.verb == "delete" && act.subject_kind == "unknown" && !pod_involved && !has_data;
                let is_high_signal = has_data
                    || !badges.is_empty()
                    || matches!(
                        act.verb.as_str(),
                        "attach" | "modify" | "change_identity" | "trace" | "enter"
                    );
                !is_host_lib_load && !is_unattributed_delete && (pod_involved || is_high_signal)
            }
        };
        if !in_scope {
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
                || subj_pod_name
                    .as_deref()
                    .is_some_and(|s| s.to_ascii_lowercase().contains(q))
                || obj_pod_name
                    .as_deref()
                    .is_some_and(|s| s.to_ascii_lowercase().contains(q))
                || badges.iter().any(|b| b.to_ascii_lowercase().contains(q));
            if !hit {
                continue;
            }
        }

        // Accumulate facet totals across the scoped dataset (before verb/temporal slice)
        if let Some(cnt) = temporal_totals.get_mut(act.temporal_state.as_str()) {
            *cnt += 1;
        }
        if let Some(cnt) = verb_totals.get_mut(act.verb.as_str()) {
            *cnt += 1;
        }
        if has_data {
            with_data_total += 1;
        }
        if !badges.is_empty() {
            memory_only_total += 1;
        }

        if let Some(ref ts) = f.temporal_state {
            if &act.temporal_state != ts {
                continue;
            }
        }
        if let Some(ref verbs) = wanted_verbs {
            if !verbs.contains(&act.verb) {
                continue;
            }
        }
        if f.with_data_only == Some(true) && !has_data {
            continue;
        }
        if f.memory_only == Some(true) && badges.is_empty() {
            continue;
        }

        scope_candidates.push(Enriched {
            act,
            ev_count,
            ev_tables: ev_set.into_iter().collect(),
            badges,
            has_data,
            runtime_family: rt_family,
            subj_pod_name,
            obj_pod_name,
            subj_proc,
            obj_proc,
        });
    }

    // Prioritize high-signal evidence for clear graph presentation:
    // 1. Temporal lane order: residual -> retained -> in_progress (or chronological within lane)
    // 2. Activities with recovered payload + memory-only badges first within each lane
    let temporal_rank = |s: &str| match s {
        "residual" => 0u8,
        "retained" => 1u8,
        "in_progress" => 2u8,
        _ => 3u8,
    };
    scope_candidates.sort_by(|a, b| {
        let a_score = (
            u8::from(!a.has_data),
            u8::from(a.badges.is_empty()),
            u8::from(a.act.subject_pod_uid.is_none() && a.act.object_pod_uid.is_none()),
            temporal_rank(&a.act.temporal_state),
            a.act.order_ns.unwrap_or(i64::MAX),
            a.act.activity_id,
        );
        let b_score = (
            u8::from(!b.has_data),
            u8::from(b.badges.is_empty()),
            u8::from(b.act.subject_pod_uid.is_none() && b.act.object_pod_uid.is_none()),
            temporal_rank(&b.act.temporal_state),
            b.act.order_ns.unwrap_or(i64::MAX),
            b.act.activity_id,
        );
        a_score.cmp(&b_score)
    });

    let total_matched = scope_candidates.len();
    let limit = f.limit.unwrap_or(120).min(500);
    let offset = f.offset.unwrap_or(0);
    let slice: Vec<_> = scope_candidates
        .into_iter()
        .skip(offset)
        .take(limit)
        .collect();

    let mut nodes_map: BTreeMap<String, Value> = BTreeMap::new();
    let mut edges: Vec<Value> = Vec::with_capacity(slice.len());

    for item in slice {
        let a = item.act;
        let dst_node = a.dst_node_id.as_deref().unwrap_or(&a.node_id);
        let src_id = node_entity_id(&a.subject_kind, &a.node_id, &a.subject_id);
        let dst_id = node_entity_id(&a.object_kind, dst_node, &a.object_id);
        let is_mem_only = !item.badges.is_empty();

        let src_entry = nodes_map.entry(src_id.clone()).or_insert_with(|| {
            json!({
                "id": src_id,
                "kind": a.subject_kind,
                "raw_id": a.subject_id,
                "label": a.subject_label,
                "node_id": a.node_id,
                "node_name": c.node_name(&a.node_id),
                "pod_uid": a.subject_pod_uid,
                "pod_name": item.subj_pod_name,
                "process_id": item.subj_proc.map(|p| c.process_id(p)),
                "runtime_family": item.subj_proc.and_then(|p| p.runtime_family.as_deref()),
                "lifecycle": item.subj_proc.map(|p| p.lifecycle.as_str()),
                "activity_count": 0u64,
                "memory_only": false
            })
        });
        src_entry["activity_count"] = json!(src_entry["activity_count"].as_u64().unwrap_or(0) + 1);
        if is_mem_only {
            src_entry["memory_only"] = json!(true);
        }

        let dst_entry = nodes_map.entry(dst_id.clone()).or_insert_with(|| {
            json!({
                "id": dst_id,
                "kind": a.object_kind,
                "raw_id": a.object_id,
                "label": a.object_label,
                "node_id": dst_node,
                "node_name": c.node_name(dst_node),
                "pod_uid": a.object_pod_uid,
                "pod_name": item.obj_pod_name,
                "process_id": item.obj_proc.map(|p| c.process_id(p)),
                "runtime_family": item.obj_proc.and_then(|p| p.runtime_family.as_deref()),
                "lifecycle": item.obj_proc.map(|p| p.lifecycle.as_str()),
                "activity_count": 0u64,
                "memory_only": false
            })
        });
        dst_entry["activity_count"] = json!(dst_entry["activity_count"].as_u64().unwrap_or(0) + 1);
        if is_mem_only {
            dst_entry["memory_only"] = json!(true);
        }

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
            "certainty": a.certainty,
            "basis": a.basis,
            "order_ns": a.order_ns,
            "time_basis": a.time_basis,
            "node_id": a.node_id,
            "node_name": c.node_name(&a.node_id),
            "dst_node_id": a.dst_node_id,
            "has_data": item.has_data,
            "data_bytes": a.data_bytes,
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
    });

    Ok(json!({
        "status": "available",
        "scope": scope,
        "summary": {
            "total_all": total_all,
            "total_matched": total_matched,
            "temporal": temporal_totals,
            "verbs": verb_totals,
            "with_data_count": with_data_total,
            "memory_only_count": memory_only_total,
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

    let mut stmt = c.reader.connection().prepare(
        "SELECT activity_id, node_id, dst_node_id, subject_kind, subject_id, subject_label,
                subject_pod_uid, verb, object_kind, object_id, object_label, object_pod_uid,
                temporal_state, certainty, basis, order_ns, time_basis, data_buffer_id,
                session_id, content_sha256, data_bytes, data_preview, detail_json
         FROM activities WHERE activity_id = ?1",
    )?;
    let act: ActivityView = stmt
        .query_row([activity_id], |r| {
            let sha_blob: Option<Vec<u8>> = r.get(19)?;
            let detail_str: String = r.get(22)?;
            Ok(ActivityView {
                activity_id: r.get(0)?,
                node_id: r.get(1)?,
                dst_node_id: r.get(2)?,
                subject_kind: r.get(3)?,
                subject_id: r.get(4)?,
                subject_label: r.get(5)?,
                subject_pod_uid: r.get(6)?,
                verb: r.get(7)?,
                object_kind: r.get(8)?,
                object_id: r.get(9)?,
                object_label: r.get(10)?,
                object_pod_uid: r.get(11)?,
                temporal_state: r.get(12)?,
                certainty: r.get(13)?,
                basis: r.get(14)?,
                order_ns: r.get(15)?,
                time_basis: r.get(16)?,
                data_buffer_id: r.get(17)?,
                session_id: r.get(18)?,
                content_sha256: sha_blob.map(hex::encode),
                data_bytes: r.get(20)?,
                data_preview: r.get(21)?,
                detail_json: serde_json::from_str(&detail_str).unwrap_or_else(|_| json!({})),
                evidence: Vec::new(),
            })
        })
        .map_err(|_| ApiError::Missing)?;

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
    let badges = objective_memory_badges(&act, &ev_tables, rt_family);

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
                        decrypted, byte_length
                 FROM sessions WHERE session_id = ?1",
                [sid],
                |r| {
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
                        "byte_length": r.get::<_, i64>(12)?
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
        "certainty": act.certainty,
        "basis": act.basis,
        "order_ns": act.order_ns,
        "time_basis": act.time_basis,
        "has_data": has_recovered_data(&act),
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

#[allow(dead_code)]
fn _keep_params_import() {
    let _ = params![];
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let badges = objective_memory_badges(&act, &tables, Some("go"));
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

    #[test]
    fn verify_all_v13_handlers_on_real_bundles_when_env_set() {
        let Ok(root) = std::env::var("RRUDROK_VERIFY_BUNDLES_DIR") else {
            return;
        };
        use crate::{config::Config, ioc_reader, memory, network};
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
            let _ = network::summary(&cat, &empty, None).expect("net summary");
            let _ = network::peers(&cat, &empty, None).expect("net peers");
            let _ = network::tcp_queues(&cat, &empty, None).expect("net tcp_queues");
            let _ = network::evidence(&cat, &empty, None).expect("net evidence");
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
                assert!(g["nodes"].is_array());
                assert!(g["edges"].is_array());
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
