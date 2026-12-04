//! Schema v13 read-only memory evidence views (`open_files`, `resource_bindings`,
//! `kernel_field_reads`, `socket_filters`, `elf_threads`, `goroutines`).

use crate::{
    repository::{self, all, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage_v13::{
    blob_to_hex,
    reader::{SocketFilterView, SocketOwnerView, SocketView},
    QueryFilter,
};
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

type ProcessScope = (Option<String>, Option<String>, Option<String>);

fn process_scope(c: &Catalog, f: &Filters) -> Result<ProcessScope, ApiError> {
    let mut node_filter = f.node.as_deref().map(|n| c.node_id(n).to_string());
    let mut pkey_filter = None;
    let mut target_filter = None;
    if let Some(ref pid) = f.process_id {
        let p = repository::find_process(c, pid)?;
        if let Some(ref wanted) = node_filter {
            if wanted != &p.node_id {
                return Err(ApiError::Missing);
            }
        }
        node_filter = Some(p.node_id);
        pkey_filter = Some(p.process_key);
        target_filter = p.target_id;
    }
    Ok((node_filter, pkey_filter, target_filter))
}

pub fn overview(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (node_filter, pkey_filter, target_filter) = process_scope(c, f)?;
    let qf = QueryFilter {
        node: node_filter.clone(),
        pod: f.pod_uid.clone(),
        target_id: target_filter.clone(),
        limit: Some(0),
        ..Default::default()
    };

    let resources_count = c
        .reader
        .open_files(&qf, pkey_filter.as_deref(), None, None, false)?
        .total;
    let filters_count = if pkey_filter.is_none() && qf.pod.is_none() && f.fd.is_none() {
        c.reader.socket_filters(&QueryFilter { limit: Some(1), ..qf.clone() })?.total
    } else {
        scoped_socket_filters(c, &qf, pkey_filter.as_deref(), f.fd)?.len() as i64
    };
    let threads_count = c.reader.elf_threads(&qf, None)?.total;
    let stacks_count = c.reader.goroutines(&qf, None, None, None)?.total;

    let nodes: Vec<Value> = c
        .nodes()
        .iter()
        .filter(|n| node_filter.as_deref().is_none_or(|wanted| wanted == n.node_id))
        .map(|n| json!({"id": n.node_id, "name": n.node_name, "status": "available"}))
        .collect();

    Ok(json!({
        "status": "available",
        "counts": {
            "resources": resources_count,
            "filters": filters_count,
            "threads": threads_count,
            "stacks": stacks_count
        },
        "nodes": nodes
    }))
}

pub fn resources(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (node_filter, pkey_filter, target_filter) = process_scope(c, f)?;
    let qf = QueryFilter {
        node: node_filter.clone(),
        pod: f.pod_uid.clone(),
        target_id: target_filter,
        limit: Some(0),
        ..Default::default()
    };
    let bindings = c
        .reader
        .resource_bindings(&qf, None, None, None)?
        .items;
    let mut bindings_by_fd: HashMap<(String, String, i64), Vec<Value>> = HashMap::new();
    for b in bindings {
        if let (Some(pk), Some(fd)) = (b.process_key.clone(), b.fd) {
            bindings_by_fd
                .entry((b.node_id.clone(), pk, fd))
                .or_default()
                .push(json!({
                    "object_id": b.object_id,
                    "type_name": b.handle_type,
                    "address": b.sock_addr,
                    "runtime_family": b.runtime_family,
                    "binding_kind": b.binding_kind,
                    "basis": b.basis
                }));
        }
    }

    let mut candidates = Vec::new();
    for of in c
        .reader
        .open_files(&qf, pkey_filter.as_deref(), None, None, false)?
        .items
    {
        if f.fd.is_some_and(|wanted| wanted != of.fd) {
            continue;
        }
        let go_objs = bindings_by_fd
            .get(&(of.node_id.clone(), of.process_key.clone(), of.fd))
            .cloned()
            .unwrap_or_default();
        if f.go_linked == Some(true) && go_objs.is_empty() {
            continue;
        }
        candidates.push((of, go_objs));
    }
    candidates.sort_by(|(a_of, a_go), (b_of, b_go)| {
        b_go.len()
            .cmp(&a_go.len())
            .then_with(|| a_of.fd.cmp(&b_of.fd))
    });
    let total = candidates.len();
    let limit = f.limit.unwrap_or(50);
    let offset = f.offset.unwrap_or(0);
    let mut items = Vec::with_capacity(limit.min(total));
    for (of, go_objs) in candidates.into_iter().skip(offset).take(limit) {
        let target_type = if of.sk_addr.is_some() {
            Some("sock")
        } else if of.pipe_inode_addr.is_some() {
            Some("pipe_inode_info")
        } else if of.inode_addr.is_some() {
            Some("inode")
        } else {
            None
        };
        let target_address = of
            .sk_addr
            .clone()
            .or_else(|| of.pipe_inode_addr.clone())
            .or_else(|| of.inode_addr.clone());
        let mut fields = Vec::new();
        if let Some(ref faddr) = of.file_addr {
            collect_kernel_fields(c, &of.node_id, "file", faddr, &mut fields)?;
        }
        if let (Some(tt), Some(ref taddr)) = (target_type, &target_address) {
            collect_kernel_fields(c, &of.node_id, tt, taddr, &mut fields)?;
        }
        items.push(json!({
            "node_id": of.node_id,
            "node_name": c.node_name(&of.node_id),
            "process_id": c.process_id_parts(&of.node_id, &of.process_key),
            "process_key": of.process_key,
            "host_pid": of.host_pid,
            "comm": of.comm,
            "pod_uid": of.pod_uid,
            "input_id": "lime:primary",
            "fd": of.fd,
            "path": of.path,
            "file_address": of.file_addr,
            "target_type": target_type,
            "target_address": target_address,
            "f_op_symbol": null,
            "f_pos": of.f_pos,
            "status": if !go_objs.is_empty() { "typed_private_data" } else { "observed" },
            "kind": of.kind,
            "go_objects": go_objs,
            "go_object_count": go_objs.len(),
            "fields": fields
        }));
    }
    Ok(json!({
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        "status": "available"
    }))
}

type ScopedSocketFilter<'a> = (SocketFilterView, Option<&'a SocketView>, Option<&'a SocketOwnerView>);

fn scoped_socket_filters<'a>(
    c: &'a Catalog,
    query: &QueryFilter,
    process_key: Option<&str>,
    fd: Option<i64>,
) -> anyhow::Result<Vec<ScopedSocketFilter<'a>>> {
    let filters = c.reader.socket_filters(query)?.items;
    if filters.is_empty() {
        return Ok(Vec::new());
    }
    let sock_by_key: HashMap<_, _> = c
        .sockets()?
        .iter()
        .map(|s| ((s.node_id.as_str(), s.sock_addr.as_str()), s))
        .collect();
    let pods = query
        .pod
        .as_ref()
        .map(|_| c.reader.pods(query, None, None))
        .transpose()?;
    let pod_keys = pods.as_ref().map(|page| {
        page.items
            .iter()
            .map(|pod| (pod.node_id.as_str(), pod.pod_uid.as_str()))
            .collect::<HashSet<_>>()
    });
    let mut matches = Vec::new();
    for sf in filters {
        let sock = sock_by_key
            .get(&(sf.node_id.as_str(), sf.sock_addr.as_str()))
            .copied();
        let owner = sock.and_then(|s| {
            s.owners.iter().find(|owner| {
                process_key.is_none_or(|key| owner.process_key == key)
                    && pod_keys.as_ref().is_none_or(|pods| {
                        owner.pod_uid.as_deref()
                            .is_some_and(|uid| pods.contains(&(owner.node_id.as_str(), uid)))
                    })
                    && fd.is_none_or(|wanted| owner.fd == wanted)
            })
        });
        if owner.is_none() && (process_key.is_some() || fd.is_some() || query.pod.is_some()) {
            continue;
        }
        matches.push((sf, sock, owner));
    }
    Ok(matches)
}

pub fn filters(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (node_filter, pkey_filter, _) = process_scope(c, f)?;
    let qf = QueryFilter {
        node: node_filter,
        pod: f.pod_uid.clone(),
        limit: Some(0),
        ..Default::default()
    };
    let mut rows = Vec::new();
    for (sf, sock, owner) in scoped_socket_filters(c, &qf, pkey_filter.as_deref(), f.fd)? {
        let mut fields = Vec::new();
        collect_kernel_fields(c, &sf.node_id, "sock", &sf.sock_addr, &mut fields)?;
        if let Some(ref prog) = sf.prog_addr {
            collect_kernel_fields(c, &sf.node_id, "bpf_prog", prog, &mut fields)?;
        }
        let bytecode_hex = sf.content_sha256.as_deref().and_then(|sha| {
            c.reader
                .read_bytes_by_sha256(sha, 0, 512, "hex", false)
                .ok()
                .map(|b| b.data)
        });
        rows.push(json!({
            "node_id": sf.node_id,
            "node_name": c.node_name(&sf.node_id),
            "process_id": owner.map(|o| c.process_id_parts(&sf.node_id, &o.process_key)),
            "process_key": owner.map(|o| o.process_key.clone()),
            "host_pid": owner.map(|o| o.host_pid),
            "comm": owner.and_then(|o| o.comm.clone()),
            "pod_uid": owner.and_then(|o| o.pod_uid.clone()),
            "fd": owner.map(|o| o.fd),
            "socket_address": sf.sock_addr,
            "family": sock.map(|s| s.family.as_str()),
            "filter_kind": sf.filter_kind,
            "program_address": sf.prog_addr,
            "program_length": sf.insn_count,
            "summary": sf.summary,
            "bytecode_sha256": sf.content_sha256,
            "bytecode_hex": bytecode_hex,
            "status": "observed",
            "fields": fields
        }));
    }
    let mut page = f.page(rows);
    page["status"] = json!("available");
    Ok(page)
}

pub fn threads(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (node_filter, _, target_filter) = process_scope(c, f)?;
    let qf = QueryFilter {
        node: node_filter,
        pod: f.pod_uid.clone(),
        target_id: target_filter,
        limit: Some(0),
        ..Default::default()
    };
    let procs_by_target: HashMap<(String, String), &rrudrok_storage_v13::ProcessView> = c
        .processes()?
        .iter()
        .filter_map(|p| {
            let tid = p.target_id.as_ref()?;
            Some(((p.node_id.clone(), format!("core:{tid}")), p))
        })
        .collect();

    let mut rows = Vec::new();
    for et in c.reader.elf_threads(&qf, None)?.items {
        let proc_meta = procs_by_target.get(&(et.node_id.clone(), et.input_id.clone()));
        let mut functions = Vec::new();
        if let (Some(rip_s), Some(pm)) = (et.rip.as_deref(), proc_meta) {
            if let (Some(tid), Some(pc)) = (
                pm.target_id.as_deref(),
                rrudrok_storage_v13::parse_hex_addr(rip_s),
            ) {
                let pc_be = rrudrok_storage_v13::addr_to_blob(pc);
                if let Ok(mut stmt) = c.reader.connection().prepare(
                    "SELECT name FROM code_units
                     WHERE node_id = ?1 AND target_id = ?2 AND start_addr_be <= ?3 AND end_addr_be > ?3
                     LIMIT 4",
                ) {
                    if let Ok(names) = stmt.query_map(params![&et.node_id, tid, &pc_be[..]], |r| {
                        r.get::<_, String>(0)
                    }) {
                        for n in names.flatten() {
                            functions.push(n);
                        }
                    }
                }
            }
        }
        rows.push(json!({
            "node_id": et.node_id,
            "node_name": c.node_name(&et.node_id),
            "process_id": proc_meta.map(|p| c.process_id(p)),
            "process_key": proc_meta.map(|p| p.process_key.clone()),
            "host_pid": et.pid.or_else(|| proc_meta.map(|p| p.host_pid)),
            "comm": proc_meta.map(|p| p.comm.clone()),
            "pod_uid": proc_meta.and_then(|p| p.pod_uid.clone()),
            "input_id": et.input_id,
            "note_id": et.thread_index,
            "tid": et.tid,
            "instruction_address": et.rip,
            "stack_address": et.rsp,
            "orig_rax": et.orig_rax,
            "functions": functions,
            "goroutines": [],
            "fields": []
        }));
    }
    let mut page = f.page(rows);
    page["status"] = json!("available");
    Ok(page)
}

pub fn stacks(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let (node_filter, _, target_filter) = process_scope(c, f)?;
    let qf = QueryFilter {
        node: node_filter,
        pod: f.pod_uid.clone(),
        target_id: target_filter,
        limit: Some(0),
        ..Default::default()
    };
    let procs_by_target: HashMap<(String, String), &rrudrok_storage_v13::ProcessView> = c
        .processes()?
        .iter()
        .filter_map(|p| {
            let tid = p.target_id.as_ref()?;
            Some(((p.node_id.clone(), tid.clone()), p))
        })
        .collect();

    let mut rows = Vec::new();
    for g in c.reader.goroutines(&qf, None, None, None)?.items {
        if let Some(ref wanted_goid) = f.goroutine_id {
            if g.goid.to_string() != *wanted_goid {
                continue;
            }
        }
        let pm = procs_by_target.get(&(g.node_id.clone(), g.target_id.clone()));
        let frames: Vec<Value> = g
            .frames
            .as_array()
            .into_iter()
            .flatten()
            .take(32)
            .map(|fr| {
                json!({
                    "name": fr.get("function").or_else(|| fr.get("func")).or_else(|| fr.get("name")),
                    "address": fr.get("pc").or_else(|| fr.get("addr")),
                    "status": fr.get("status").or_else(|| fr.get("frame_status")).unwrap_or(&json!("observed"))
                })
            })
            .collect();
        let frames_status = if frames.is_empty() {
            "unavailable"
        } else {
            "available"
        };
        rows.push(json!({
            "node_id": g.node_id,
            "node_name": c.node_name(&g.node_id),
            "process_id": pm.map(|p| c.process_id(p)),
            "process_key": pm.map(|p| p.process_key.clone()),
            "host_pid": g.host_pid.or_else(|| pm.map(|p| p.host_pid)),
            "comm": g.comm.or_else(|| pm.map(|p| p.comm.clone())),
            "pod_uid": g.pod_uid.or_else(|| pm.and_then(|p| p.pod_uid.clone())),
            "input_id": format!("core:{}", g.target_id),
            "goroutine_id": g.goid.to_string(),
            "g_addr": g.g_addr,
            "status": g.status_label,
            "wait_reason": g.waitreason,
            "top_function": g.top_func_name,
            "top_pc": g.top_pc,
            "stack_low": g.stack_lo,
            "stack_high": g.stack_hi,
            "frame_count": g.frame_count,
            "frames_status": frames_status,
            "frames": frames
        }));
    }
    let mut page = f.page(rows);
    page["status"] = json!("available");
    Ok(page)
}

fn collect_kernel_fields(
    c: &Catalog,
    node_id: &str,
    type_name: &str,
    addr_hex: &str,
    out: &mut Vec<Value>,
) -> anyhow::Result<()> {
    let Some(addr) = rrudrok_storage_v13::parse_hex_addr(addr_hex) else {
        return Ok(());
    };
    let addr_be = rrudrok_storage_v13::addr_to_blob(addr);
    let mut stmt = c.reader.connection().prepare_cached(
        "SELECT field_name, status, decoded_value, raw_hex, bit_length, pointer_target_be
         FROM kernel_field_reads
         WHERE node_id = ?1 AND type_name = ?2 AND addr_be = ?3
         ORDER BY field_ordinal
         LIMIT 24",
    )?;
    let mut rows = stmt.query(params![node_id, type_name, &addr_be[..]])?;
    while let Some(r) = rows.next()? {
        let ptr_be: Option<Vec<u8>> = r.get(5)?;
        out.push(json!({
            "input_id": "lime:primary",
            "type": type_name,
            "member": r.get::<_, String>(0)?,
            "status": r.get::<_, String>(1)?,
            "value": r.get::<_, Option<String>>(2)?,
            "bytes_hex": r.get::<_, Option<String>>(3)?,
            "address": ptr_be.as_deref().and_then(blob_to_hex).unwrap_or_else(|| addr_hex.to_string()),
            "bit_width": r.get::<_, i64>(4)?,
            "spans": []
        }));
    }
    Ok(())
}

#[allow(dead_code)]
fn _keep_all_import() -> QueryFilter {
    all()
}
