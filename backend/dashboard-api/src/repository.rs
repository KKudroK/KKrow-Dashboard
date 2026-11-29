use crate::{
    config::Config,
    ioc_reader,
    routes::{ApiError, ApiResult, Filters},
};
use chrono::{DateTime, Utc};
use rrudrok_storage::{
    reader::{CodeUnitView, ProcessView},
    AnalysisReader, QueryFilter,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

pub struct Catalog<'a> {
    pub config: &'a Config,
    pub reader: AnalysisReader,
    pub run_id: String,
    nodes: HashMap<String, String>,
}

impl<'a> Catalog<'a> {
    pub fn open(config: &'a Config) -> anyhow::Result<Self> {
        let reader = AnalysisReader::open_for_dashboard(&config.case_dir)?;
        let run_id: String =
            reader
                .conn
                .query_row("SELECT run_id FROM analysis_runs LIMIT 1", [], |row| {
                    row.get(0)
                })?;
        anyhow::ensure!(!run_id.is_empty(), "No analysis run identified");
        let nodes = reader
            .nodes()?
            .into_iter()
            .map(|n| (n.node_name, n.node_id))
            .collect();
        Ok(Self {
            config,
            reader,
            run_id,
            nodes,
        })
    }

    pub fn node_id<'b>(&'b self, name: &'b str) -> &'b str {
        self.nodes.get(name).map_or(name, String::as_str)
    }

    pub fn matches_node(&self, filter: &Filters, name: &str) -> bool {
        filter.node.as_ref().is_none_or(|n| self.node_id(name) == n)
    }

    pub fn has_network_table(&self, name: &str) -> bool {
        self.reader.caps.has_table(name)
            || self.reader.sub_nodes.iter().any(|n| n.caps.has_table(name))
    }

    pub fn process_id(&self, p: &ProcessView) -> String {
        id("process", (self.node_id(&p.node_name), &p.process_key))
    }

    pub fn process_row(&self, p: &ProcessView) -> Value {
        json!({
            "id": self.process_id(p), "process_key": p.process_key, "node_id": self.node_id(&p.node_name),
            "node_name": p.node_name, "host_pid": p.host_pid, "host_tgid": p.host_tgid, "ppid": p.ppid,
            "comm": p.comm, "target_id": p.target_id, "pod_uid": p.pod_uid, "pod_name": p.pod_name,
            "namespace": p.pod_namespace, "container_id": p.container_id,
            "match_status": p.match_status, "runtime_family": p.runtime_family, "runtime_version": p.runtime_version,
            "pid": p.host_pid, "node": p.node_name, "runtime": p.runtime_family
        })
    }
}

pub fn id(prefix: &str, fields: impl Serialize) -> String {
    let hash = Sha256::digest(serde_json::to_vec(&fields).expect("serializable ID fields"));
    format!("{prefix}_{}", hex::encode(hash))
}

pub fn all() -> QueryFilter {
    QueryFilter {
        all: true,
        ..Default::default()
    }
}

pub fn selected(id: Option<&str>) -> Result<&str, ApiError> {
    id.ok_or(ApiError::Invalid)
}

pub fn timestamp(value: &str) -> Option<String> {
    DateTime::parse_from_rfc3339(value)
        .map(|dt| dt.with_timezone(&Utc))
        .ok()
        .or_else(|| {
            value
                .parse::<i64>()
                .ok()
                .and_then(DateTime::from_timestamp_secs)
        })
        .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true))
}

pub fn availability(available: bool, reason: &str) -> Value {
    json!({"available": available, "reason": (!available).then_some(reason)})
}

pub fn case(c: &Catalog, _: &Filters, _: Option<&str>) -> ApiResult {
    let s = c.reader.summary()?;
    let nodes = c.reader.nodes()?.into_iter().map(|n| json!({
        "id": n.node_id, "name": n.node_name, "boot_id": n.boot_id, "kernel_release": n.kernel_release
    })).collect::<Vec<_>>();
    let windows = s
        .capture_windows
        .into_iter()
        .map(|w| {
            json!({
                "node_id": c.node_id(&w.node_name), "node_name": w.node_name, "atomic": w.atomic,
                "policy": w.capture_policy, "clock_domain": w.clock_domain,
                "started_at": timestamp(&w.started), "finished_at": timestamp(&w.finished)
            })
        })
        .collect::<Vec<_>>();
    let containers = c
        .reader
        .processes(&all())?
        .into_iter()
        .filter_map(|p| p.container_id.map(|key| (p.node_name, key)))
        .collect::<std::collections::HashSet<_>>()
        .len();
    let reputation = match ioc_reader::worker_available(c) {
        Ok(available) => availability(available, "worker_results_unavailable"),
        Err(error) => {
            eprintln!("Dashboard could not inspect ioc.db: {error:#}");
            availability(false, "worker_database_unreadable")
        }
    };
    Ok(json!({
        "overall_status": s.overall_status, "schema_version": s.schema_version, "is_cluster": s.is_cluster,
        "started_at": timestamp(&s.started_at), "ended_at": timestamp(&s.ended_at),
        "capture_windows": windows, "nodes": nodes,
        "counts": {
            "pods": s.counts.pods, "containers": containers, "processes": s.counts.processes,
            "sockets": s.counts.sockets, "conntrack": s.counts.conntrack, "code_units": s.counts.code_units
        },
        "features": {
            "workload": availability(c.reader.caps.has_table("processes"), "workload_not_stored"),
            "cfg": availability(s.counts.code_units > 0, "code_not_recovered"),
            "network": availability(c.has_network_table("kernel_sockets"), "network_not_stored"),
            "indicators": availability(c.reader.caps.has_table("indicator_candidates"), "indicators_not_stored"),
            "reputation": reputation
        }
    }))
}

struct Workload {
    row: Value,
    containers: BTreeMap<String, Vec<Value>>,
    unattributed: Vec<Value>,
}

fn workload(
    c: &Catalog,
    node: &str,
    uid: Option<&str>,
    name: Option<&str>,
    namespace: Option<&str>,
) -> Workload {
    Workload {
        row: json!({
            "id": id("pod", (c.node_id(node), uid)), "node_id": c.node_id(node), "node_name": node,
            "pod_uid": uid, "pod_name": name, "namespace": namespace
        }),
        containers: BTreeMap::new(),
        unattributed: Vec::new(),
    }
}

pub fn workloads(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let mut groups = BTreeMap::new();
    for pod in c.reader.pods(&all())? {
        if c.matches_node(f, &pod.node_name)
            && f.pod_uid.as_ref().is_none_or(|uid| uid == &pod.pod_uid)
        {
            let mut group = workload(
                c,
                &pod.node_name,
                Some(&pod.pod_uid),
                pod.pod_name.as_deref(),
                pod.pod_namespace.as_deref(),
            );
            group.row["pod_ip"] = json!(pod.pod_ip);
            group.row["state"] = json!(pod.state);
            groups.insert((Some(pod.pod_uid), pod.node_name), group);
        }
    }
    for p in c.reader.processes(&all())? {
        if !c.matches_node(f, &p.node_name)
            || f.pod_uid
                .as_ref()
                .is_some_and(|uid| Some(uid) != p.pod_uid.as_ref())
        {
            continue;
        }
        let group = groups
            .entry((p.pod_uid.clone(), p.node_name.clone()))
            .or_insert_with(|| {
                workload(
                    c,
                    &p.node_name,
                    p.pod_uid.as_deref(),
                    p.pod_name.as_deref(),
                    p.pod_namespace.as_deref(),
                )
            });
        let row = c.process_row(&p);
        if let Some(cid) = &p.container_id {
            group.containers.entry(cid.clone()).or_default().push(row);
        } else {
            group.unattributed.push(row);
        }
    }
    let mut rows = Vec::with_capacity(groups.len());
    for (
        _,
        Workload {
            mut row,
            containers,
            unattributed,
        },
    ) in groups
    {
        row["containers"] = json!(containers.into_iter().map(|(cid, processes)| {
            json!({"id": id("container", (&row["id"], &cid)), "container_id": cid, "processes": processes})
        }).collect::<Vec<_>>());
        row["processes_unattributed"] = json!(unattributed);
        rows.push(row);
    }
    // Present actual Pods before the groups of host processes without attribution.
    rows.sort_by_key(|row| row["pod_uid"].is_null());
    Ok(f.page(rows))
}

pub fn processes(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let rows = c
        .reader
        .processes(&all())?
        .iter()
        .filter(|p| {
            c.matches_node(f, &p.node_name)
                && f.pod_uid
                    .as_ref()
                    .is_none_or(|uid| p.pod_uid.as_ref() == Some(uid))
                && f.has_target
                    .is_none_or(|required| p.target_id.is_some() == required)
        })
        .map(|p| c.process_row(p))
        .collect();
    Ok(f.page(rows))
}

pub fn find_process(c: &Catalog, process_id: &str) -> Result<ProcessView, ApiError> {
    c.reader
        .processes(&all())?
        .into_iter()
        .find(|p| c.process_id(p) == process_id)
        .ok_or(ApiError::Missing)
}

pub fn process(c: &Catalog, _: &Filters, id: Option<&str>) -> ApiResult {
    Ok(c.process_row(&find_process(c, selected(id)?)?))
}

fn function_id(c: &Catalog, code: &CodeUnitView) -> String {
    id(
        "function",
        (
            code.source_node_id
                .as_deref()
                .unwrap_or_else(|| c.node_id(&code.node_name)),
            &code.target_id,
            &code.unit_id,
        ),
    )
}

pub fn functions(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let target_id = f.target_id.as_ref().ok_or(ApiError::Invalid)?;
    if !c
        .reader
        .processes(&all())?
        .iter()
        .any(|p| p.target_id.as_ref() == Some(target_id))
    {
        return Err(ApiError::Missing);
    }
    let query = QueryFilter {
        target_id: Some(target_id.clone()),
        ..all()
    };
    let rows = c.reader.code(&query)?.into_iter().map(|unit| json!({
        "id": function_id(c, &unit), "node_id": unit.source_node_id.as_deref().unwrap_or_else(|| c.node_id(&unit.node_name)), "node_name": unit.node_name,
        "unit_id": unit.unit_id, "target_id": target_id, "name": unit.name,
        "start_addr": unit.start_addr, "end_addr": unit.end_addr, "source_file": unit.source_file,
        "source_line": unit.source_line, "representations": unit.representations
    })).collect();
    Ok(f.page(rows))
}

pub fn function(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    let id = selected(id)?;
    let view = f.view.as_deref().unwrap_or("cfg");
    Filters::require_values(Some(view), &["cfg", "pseudocode"])?;
    let unit = c
        .reader
        .code(&all())?
        .into_iter()
        .find(|row| function_id(c, row) == id)
        .ok_or(ApiError::Missing)?;
    let detail = c
        .reader
        .code_unit_detail_in_source(
            &unit.node_name,
            unit.source_node_id.as_deref(),
            &unit.unit_id,
            &unit.target_id,
        )?
        .and_then(|code| code.detail)
        .unwrap_or_default();
    let keys: &[&str] = if view == "cfg" {
        &["control_flow"]
    } else {
        &["rust_like", "pseudocode"]
    };
    let content = keys.iter().find_map(|key| {
        let record = detail.get(key)?;
        let mut payload = record.get("payload").unwrap_or(record).clone();
        if view == "pseudocode" {
            let code = payload
                .get("code")
                .or_else(|| payload.get("text"))
                .or_else(|| payload.get("source"))
                .and_then(Value::as_str)?
                .to_owned();
            payload["code"] = json!(code);
        }
        Some(payload)
    });
    let available = content.is_some();
    Ok(json!({
        "id": id, "view": view, "name": unit.name, "start_addr": unit.start_addr, "end_addr": unit.end_addr,
        "available": available, "reason": (!available).then_some("representation_missing"),
        "execution_history": false, view: content
    }))
}
