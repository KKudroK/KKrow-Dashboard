use crate::{
    config::Config,
    ioc_reader,
    routes::{ApiError, ApiResult, Filters},
};
use anyhow::Context;
use chrono::{DateTime, Utc};
use rrudrok_storage::{
    reader::{CodeUnitView, DbCapabilities, FdView, NetView, PodView, ProcessView},
    AnalysisReader, QueryFilter,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cell::OnceCell,
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::ErrorKind,
};

mod legacy_code;

pub struct Catalog<'a> {
    pub config: &'a Config,
    pub reader: AnalysisReader,
    pub run_id: String,
    nodes: HashMap<String, String>,
    processes: OnceCell<Vec<ProcessView>>,
    container_names: OnceCell<HashMap<String, String>>,
    pods: OnceCell<Vec<PodView>>,
    code: OnceCell<Vec<CodeUnitView>>,
    code_counts: OnceCell<HashMap<String, (usize, usize)>>,
    network: OnceCell<NetView>,
    descriptors: OnceCell<Vec<FdView>>,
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
            processes: OnceCell::new(),
            container_names: OnceCell::new(),
            pods: OnceCell::new(),
            code: OnceCell::new(),
            code_counts: OnceCell::new(),
            network: OnceCell::new(),
            descriptors: OnceCell::new(),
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

    pub(crate) fn processes(&self) -> anyhow::Result<&[ProcessView]> {
        Ok(self.read_once(&self.processes, || self.reader.processes(&all()))?)
    }

    pub(crate) fn pods(&self) -> anyhow::Result<&[PodView]> {
        Ok(self.read_once(&self.pods, || self.reader.pods(&all()))?)
    }

    pub(crate) fn code_units(&self) -> anyhow::Result<&[CodeUnitView]> {
        Ok(self.read_once(&self.code, || self.reader.code(&all()))?)
    }

    fn code_counts(&self) -> anyhow::Result<&HashMap<String, (usize, usize)>> {
        self.read_once(&self.code_counts, || {
            let mut counts = HashMap::<String, (usize, usize)>::new();
            for unit in self.code_units()? {
                let (functions, graphs) = counts.entry(code_target_id(unit)).or_default();
                *functions += 1;
                *graphs += usize::from(
                    unit.representations
                        .iter()
                        .any(|r| r.starts_with("control_flow:")),
                );
            }
            Ok(counts)
        })
    }

    pub(crate) fn network_records(&self) -> anyhow::Result<&NetView> {
        self.read_once(&self.network, || self.reader.net(&all()))
    }

    pub(crate) fn file_descriptors(&self) -> anyhow::Result<&[FdView]> {
        Ok(self.read_once(&self.descriptors, || self.reader.fds(&all()))?)
    }

    fn read_once<'b, T>(
        &self,
        cache: &'b OnceCell<T>,
        read: impl FnOnce() -> anyhow::Result<T>,
    ) -> anyhow::Result<&'b T> {
        if let Some(data) = cache.get() {
            return Ok(data);
        }
        let data = read()?;
        Ok(cache.get_or_init(|| data))
    }

    pub fn process_id(&self, p: &ProcessView) -> String {
        id("process", (self.node_id(&p.node_name), &p.process_key))
    }

    pub fn process_row(&self, p: &ProcessView) -> anyhow::Result<Value> {
        let container_names = self.read_once(&self.container_names, || {
            let mut names = read_container_names(&self.reader.conn, &self.reader.caps)?;
            let path = self.config.case_dir.join("container_names.json");
            match fs::read(&path) {
                Ok(bytes) => {
                    let captured: Vec<CapturedContainerName> = serde_json::from_slice(&bytes)
                        .with_context(|| format!("Read {}", path.display()))?;
                    extend_container_names(&mut names, self.processes()?, &captured);
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error).with_context(|| format!("Read {}", path.display())),
            }
            Ok(names)
        })?;
        let (code_units, cfg_units) = if let Some(target) = &p.target_id {
            self.code_counts()?.get(target).copied().unwrap_or_default()
        } else {
            (0, 0)
        };
        Ok(json!({
            "id": self.process_id(p), "process_key": p.process_key, "node_id": self.node_id(&p.node_name),
            "node_name": p.node_name, "host_pid": p.host_pid, "host_tgid": p.host_tgid, "ppid": p.ppid,
            "comm": p.comm, "target_id": p.target_id, "pod_uid": stored_pod_uid(p.pod_uid.as_deref()), "pod_name": p.pod_name,
            "namespace": p.pod_namespace, "container_id": p.container_id,
            "container_name": container_names.get(&p.process_key),
            "code_units": code_units, "cfg_units": cfg_units,
            "match_status": p.match_status, "runtime_family": p.runtime_family, "runtime_version": p.runtime_version,
            "pid": p.host_pid, "node": p.node_name, "runtime": p.runtime_family
        }))
    }
}

fn read_container_names(
    conn: &Connection,
    caps: &DbCapabilities,
) -> anyhow::Result<HashMap<String, String>> {
    if !caps.has_col("processes", "container_name") {
        return Ok(HashMap::new());
    }
    let mut stmt = conn.prepare(
        "SELECT process_key, container_name FROM processes
         WHERE container_id IS NOT NULL AND container_name IS NOT NULL",
    )?;
    let mut rows = stmt.query([])?;
    let mut names = HashMap::new();
    while let Some(row) = rows.next()? {
        let Ok(name) = row.get_ref(1)?.as_str() else {
            continue;
        };
        let name = name.trim();
        if !name.is_empty() {
            names.insert(row.get(0)?, name.to_owned());
        }
    }
    Ok(names)
}

#[derive(Deserialize)]
struct CapturedContainerName {
    node_name: String,
    pod_uid: String,
    container_id: String,
    container_name: String,
}

fn container_identity(p: &ProcessView) -> Option<(&str, &str, &str)> {
    Some((
        &p.node_name,
        stored_pod_uid(p.pod_uid.as_deref())?,
        p.container_id.as_deref()?,
    ))
}

fn extend_container_names(
    names: &mut HashMap<String, String>,
    processes: &[ProcessView],
    captured: &[CapturedContainerName],
) {
    let stored = processes.iter().filter_map(|p| {
        Some((container_identity(p)?, names.get(&p.process_key)?.as_str()))
    });
    let captured = captured.iter().map(|c| {
        (
            (c.node_name.as_str(), c.pod_uid.as_str(), c.container_id.as_str()),
            c.container_name.trim(),
        )
    });
    let mut by_container = HashMap::new();
    for (identity, name) in stored.chain(captured).filter(|(_, name)| !name.is_empty()) {
        by_container
            .entry(identity)
            .and_modify(|saved| {
                if *saved != Some(name) {
                    *saved = None;
                }
            })
            .or_insert(Some(name));
    }
    let additions: Vec<_> = processes
        .iter()
        .filter(|p| !names.contains_key(&p.process_key))
        .filter_map(|p| {
            let name = (*by_container.get(&container_identity(p)?)?)?;
            Some((p.process_key.clone(), name.to_owned()))
        })
        .collect();
    names.extend(additions);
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

fn stored_pod_uid(uid: Option<&str>) -> Option<&str> {
    uid.filter(|uid| !uid.is_empty())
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
    let processes = c.processes()?;
    let pod_count = c
        .pods()?
        .iter()
        .filter_map(|pod| stored_pod_uid(Some(&pod.pod_uid)))
        .chain(
            processes
                .iter()
                .filter_map(|p| stored_pod_uid(p.pod_uid.as_deref())),
        )
        .collect::<BTreeSet<_>>()
        .len();
    let containers = processes
        .iter()
        .filter_map(|p| {
            p.container_id
                .as_deref()
                .map(|key| (p.node_name.as_str(), key))
        })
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
            "pods": pod_count, "containers": containers, "processes": s.counts.processes,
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
    inventory_has_runtime: bool,
}

impl Workload {
    fn has_node_evidence(&self) -> bool {
        self.inventory_has_runtime || !self.containers.is_empty() || !self.unattributed.is_empty()
    }

    fn display_priority(&self) -> u8 {
        if self.containers.is_empty() && self.unattributed.is_empty() {
            2
        } else if self.row["pod_uid"].is_null() || self.containers.is_empty() {
            1
        } else {
            0
        }
    }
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
        inventory_has_runtime: false,
    }
}

fn resolve_pod(uid: &str, mut observations: Vec<Workload>) -> Workload {
    let observation_ids = observations
        .iter()
        .map(|group| group.row["id"].clone())
        .collect::<Vec<_>>();
    let mut owners = observations
        .iter()
        .enumerate()
        .filter(|(_, group)| group.has_node_evidence())
        .map(|(index, _)| index);
    let owner = owners.next().filter(|_| owners.next().is_none());
    let mut group = if let Some(index) = owner {
        observations.swap_remove(index)
    } else {
        // Recovered metadata can appear on many nodes without identifying where the Pod ran.
        let shared_field = |field: &str| {
            let mut values = observations
                .iter()
                .map(|group| &group.row[field])
                .filter(|value| !value.is_null() && value.as_str() != Some(""));
            values
                .next()
                .filter(|first| values.all(|value| value == *first))
                .cloned()
                .unwrap_or(Value::Null)
        };
        Workload {
            row: json!({
                "id": id("pod", uid), "node_id": null, "node_name": null, "pod_uid": uid,
                "pod_name": shared_field("pod_name"), "namespace": shared_field("namespace"),
                "pod_ip": shared_field("pod_ip"), "state": shared_field("state")
            }),
            containers: BTreeMap::new(),
            unattributed: Vec::new(),
            inventory_has_runtime: false,
        }
    };
    // Older links used the observation's node and UID as their key.
    group.row["observation_ids"] = Value::Array(
        observation_ids
            .into_iter()
            .filter(|id| id != &group.row["id"])
            .collect(),
    );
    group
}

fn workload_container(pod_id: &Value, container_id: &str, processes: Vec<Value>) -> Value {
    let mut names = processes
        .iter()
        .filter_map(|p| p["container_name"].as_str());
    let name = names
        .next()
        .filter(|first| names.all(|other| other == *first));
    json!({
        "id": id("container", (pod_id, container_id)),
        "container_id": container_id, "container_name": name, "processes": processes
    })
}

pub fn workloads(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let mut groups = BTreeMap::new();
    let matches_pod = |uid| f.pod_uid.as_deref().is_none_or(|filter| Some(filter) == uid);
    for pod in c.pods()? {
        let uid = stored_pod_uid(Some(&pod.pod_uid));
        if uid.is_some() && matches_pod(uid) {
            let mut group = workload(
                c,
                &pod.node_name,
                uid,
                pod.pod_name.as_deref(),
                pod.pod_namespace.as_deref(),
            );
            group.row["pod_ip"] = json!(pod.pod_ip);
            group.row["state"] = json!(pod.state);
            group.inventory_has_runtime = pod.live_proc_count > 0
                || pod.target_dump_count > 0
                || pod.pause_pid.is_some_and(|pid| pid > 0);
            groups.insert((uid, pod.node_name.as_str()), group);
        }
    }
    for p in c.processes()? {
        let uid = stored_pod_uid(p.pod_uid.as_deref());
        if !matches_pod(uid) {
            continue;
        }
        let group = groups
            .entry((uid, p.node_name.as_str()))
            .or_insert_with(|| {
                workload(
                    c,
                    &p.node_name,
                    uid,
                    p.pod_name.as_deref(),
                    p.pod_namespace.as_deref(),
                )
            });
        let row = c.process_row(p)?;
        if let Some(cid) = &p.container_id {
            group.containers.entry(cid.clone()).or_default().push(row);
        } else {
            group.unattributed.push(row);
        }
    }
    let mut by_uid = BTreeMap::<_, Vec<_>>::new();
    let mut ordered = Vec::new();
    for ((uid, _), group) in groups {
        if let Some(uid) = uid {
            by_uid.entry(uid).or_default().push(group);
        } else {
            ordered.push(group);
        }
    }
    ordered.extend(
        by_uid
            .into_iter()
            .map(|(uid, groups)| resolve_pod(uid, groups)),
    );
    ordered.retain(|group| {
        f.node
            .as_deref()
            .is_none_or(|node| group.row["node_id"].as_str() == Some(node))
    });
    ordered.sort_by_key(Workload::display_priority);
    let mut rows = Vec::with_capacity(ordered.len());
    for Workload {
        mut row,
        containers,
        unattributed,
        ..
    } in ordered
    {
        row["containers"] = json!(containers
            .into_iter()
            .map(|(cid, processes)| { workload_container(&row["id"], &cid, processes) })
            .collect::<Vec<_>>());
        row["processes_unattributed"] = json!(unattributed);
        rows.push(row);
    }
    Ok(f.page(rows))
}

pub fn processes(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let mut rows = c
        .processes()?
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
        .collect::<anyhow::Result<Vec<_>>>()?;
    if f.view.as_deref() == Some("cfg") {
        rows.sort_by_key(|row| row["cfg_units"].as_u64().unwrap_or(0) == 0);
    }
    Ok(f.page(rows))
}

pub fn find_process(c: &Catalog, process_id: &str) -> Result<ProcessView, ApiError> {
    c.processes()?
        .iter()
        .find(|p| c.process_id(p) == process_id)
        .cloned()
        .ok_or(ApiError::Missing)
}

pub fn process(c: &Catalog, _: &Filters, id: Option<&str>) -> ApiResult {
    Ok(c.process_row(&find_process(c, selected(id)?)?)?)
}

pub(crate) fn code_target_id(code: &CodeUnitView) -> String {
    match &code.source_node_id {
        Some(node) => format!("{node}:{}", code.target_id),
        None => code.target_id.clone(),
    }
}

pub(crate) fn function_id(c: &Catalog, code: &CodeUnitView) -> String {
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
    Filters::require_values(f.view.as_deref(), &["cfg", "pseudocode", "investigation"])?;
    let target_id = f.target_id.as_ref().ok_or(ApiError::Invalid)?;
    if !c
        .processes()?
        .iter()
        .any(|p| p.target_id.as_ref() == Some(target_id))
    {
        return Err(ApiError::Missing);
    }
    let query = QueryFilter {
        target_id: Some(target_id.clone()),
        ..all()
    };
    if f.view.as_deref() == Some("investigation") {
        return investigation_functions(c, f, &query, target_id);
    }
    let rows = c.reader.code(&query)?.into_iter()
        .filter(|unit| code_target_id(unit) == *target_id)
        .filter(|unit| match f.view.as_deref() {
            Some("cfg") => unit.representations.iter().any(|kind| kind.starts_with("control_flow:")),
            Some("pseudocode") => unit.representations.iter().any(|kind|
                kind.starts_with("rust_like:") || kind.starts_with("pseudocode:")),
            _ => true,
        })
        .map(|unit| json!({
        "id": function_id(c, &unit), "node_id": unit.source_node_id.as_deref().unwrap_or_else(|| c.node_id(&unit.node_name)), "node_name": unit.node_name,
        "unit_id": unit.unit_id, "target_id": target_id, "name": unit.name,
        "start_addr": unit.start_addr, "end_addr": unit.end_addr, "source_file": unit.source_file,
        "source_line": unit.source_line, "representations": unit.representations
    })).collect();
    Ok(f.page(rows))
}

fn representation<'a>(detail: &'a Value, kind: &str) -> Option<&'a Value> {
    let record = detail.get(kind)?;
    Some(record.get("payload").unwrap_or(record))
}

fn saved_function_detail(c: &Catalog, unit: &CodeUnitView) -> anyhow::Result<Value> {
    Ok(c.reader
        .code_unit_detail_in_source(
            &unit.node_name,
            unit.source_node_id.as_deref(),
            &unit.unit_id,
            &unit.target_id,
        )?
        .and_then(|code| code.detail)
        .unwrap_or_default())
}

fn pseudocode(detail: &Value) -> Option<Value> {
    ["rust_like", "pseudocode"].iter().find_map(|key| {
        let mut payload = representation(detail, key)?.clone();
        let code = payload
            .get("code")
            .or_else(|| payload.get("text"))
            .or_else(|| payload.get("source"))
            .and_then(Value::as_str)?
            .to_owned();
        payload["code"] = json!(code);
        Some(payload)
    })
}

fn investigation_functions(
    c: &Catalog,
    f: &Filters,
    query: &QueryFilter,
    target: &str,
) -> ApiResult {
    let has = |unit: &CodeUnitView, kind: &str| {
        unit.representations
            .iter()
            .any(|entry| entry.split_once(':').is_some_and(|(name, _)| name == kind))
    };
    let units = c
        .reader
        .code(query)?
        .into_iter()
        .filter(|unit| code_target_id(unit) == target)
        .filter(|unit| {
            has(unit, "control_flow") || has(unit, "rust_like") || has(unit, "pseudocode")
        })
        .collect::<Vec<_>>();
    // Most processes fit within the byte budget. Avoid reopening the catalog
    // between small batches when the caller asks for the full investigation.
    let limit = f.limit.unwrap_or(1000);
    let offset = f.offset.unwrap_or(0);
    // Leave room for the page and case metadata under the API response limit.
    let budget = 3 * 1024 * 1024;
    let mut bytes = 0;
    let mut items = Vec::new();
    let mut sources = HashMap::new();
    for unit in units.iter().skip(offset).take(limit) {
        let records = sources
            .entry(unit.source_node_id.as_deref())
            .or_insert_with(|| legacy_code::Records::open(&c.reader, unit.source_node_id.as_deref()));
        let detail = records
            .as_mut()
            .and_then(|records| records.read(&unit.unit_id).ok())
            .unwrap_or_else(|| saved_function_detail(c, unit).unwrap_or_default());
        let source = pseudocode(&detail).map(|source| {
            json!({
                "code": source["code"], "mode": source["mode"], "line_map": source["line_map"],
                "literals": source["literals"],
            })
        });
        let flow = representation(&detail, "control_flow")
            .filter(|payload| payload.is_object())
            .map(|payload| {
                let blocks = payload["blocks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|block| json!({"start": block["start"], "end": block["end"]}))
                    .collect::<Vec<_>>();
                json!({"blocks": blocks, "calls": payload["calls"]})
            });
        let mut item = json!({
            "id": function_id(c, unit), "target_id": target, "name": unit.name,
            "start_addr": unit.start_addr, "end_addr": unit.end_addr,
            "complete": (source.is_some() || !(has(unit, "rust_like") || has(unit, "pseudocode")))
                && (flow.is_some() || !has(unit, "control_flow")),
            "pseudocode": source, "cfg": flow,
        });
        let mut size = serde_json::to_vec(&item)?.len() + 1;
        if size > budget {
            item["pseudocode"] = Value::Null;
            item["cfg"] = Value::Null;
            item["complete"] = json!(false);
            size = serde_json::to_vec(&item)?.len() + 1;
        }
        if bytes + size > budget && !items.is_empty() {
            break;
        }
        bytes += size;
        items.push(item);
    }
    Ok(json!({"items": items, "total": units.len(), "limit": limit, "offset": offset}))
}

fn code_address(value: &str) -> Option<u64> {
    let hex = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
        .unwrap_or(value);
    u64::from_str_radix(hex, 16).ok()
}

fn cfg_details(
    c: &Catalog,
    unit: &CodeUnitView,
    detail: &Value,
    cfg: &mut Value,
) -> anyhow::Result<()> {
    let reader = &c.reader;
    let source = unit
        .source_node_id
        .as_ref()
        .and_then(|id| reader.sub_nodes.iter().find(|node| &node.node_id == id));
    let (conn, caps) = source.map_or((&reader.conn, &reader.caps), |node| {
        (&node.conn, &node.caps)
    });

    if caps.has_col("code_representations", "record_id") {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT record_id FROM code_representations
              WHERE unit_id = ?1 AND kind = 'control_flow' AND record_id IS NOT NULL LIMIT 2",
        )?;
        let ids = stmt
            .query_map([&unit.unit_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if let [id] = ids.as_slice() {
            cfg["record_id"] = json!(id);
        }
    }

    let mut goroutines = BTreeMap::<u64, Vec<String>>::new();
    if caps.has_col("goroutines", "top_pc") {
        let mut stmt = conn.prepare(
            "SELECT top_pc, goid FROM goroutines WHERE target_id = ?1 AND top_pc IS NOT NULL",
        )?;
        let mut rows = stmt.query([&unit.target_id])?;
        while let Some(row) = rows.next()? {
            if let Some(pc) = code_address(&row.get::<_, String>(0)?) {
                goroutines.entry(pc).or_default().push(row.get(1)?);
            }
        }
    }

    let disassembly =
        representation(detail, "disassembly").and_then(|value| value.get("instructions"));
    attach_cfg_blocks(cfg, disassembly, &goroutines);
    Ok(())
}

fn attach_cfg_blocks(
    cfg: &mut Value,
    disassembly: Option<&Value>,
    goroutines: &BTreeMap<u64, Vec<String>>,
) {
    let assembly = disassembly
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|insn| {
            let pc = code_address(insn["pc"].as_str()?)?;
            let mnemonic = insn["mnemonic"].as_str()?;
            let operands = insn["op_str"].as_str().unwrap_or_default();
            Some((pc, (mnemonic, operands)))
        })
        .collect::<BTreeMap<_, _>>();
    let Some(blocks) = cfg.get_mut("blocks").and_then(Value::as_array_mut) else {
        return;
    };
    for block in blocks {
        let Some(start) = block["start"].as_str().and_then(code_address) else {
            continue;
        };
        let last = block["end"]
            .as_str()
            .and_then(code_address)
            .and_then(|end| end.checked_sub(1))
            .unwrap_or(start);
        if last < start {
            continue;
        }
        let mut snippet = assembly
            .range(start..=last)
            .rev()
            .take(2)
            .map(|(_, &(mnemonic, operands))| json!({"mnemonic": mnemonic, "operands": operands}))
            .collect::<Vec<_>>();
        if !snippet.is_empty() {
            snippet.reverse();
            block["assembly"] = json!(snippet);
        }
        let goids = goroutines
            .range(start..=last)
            .flat_map(|(_, ids)| ids)
            .collect::<BTreeSet<_>>();
        if !goids.is_empty() {
            block["goroutine_ids"] = json!(goids);
        }
    }
}

pub fn function(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    let id = selected(id)?;
    let view = f.view.as_deref().unwrap_or("cfg");
    Filters::require_values(Some(view), &["cfg", "pseudocode"])?;
    let unit = c
        .code_units()?
        .iter()
        .find(|row| function_id(c, row) == id)
        .ok_or(ApiError::Missing)?;
    let target = code_target_id(unit);
    if f.target_id
        .as_deref()
        .is_some_and(|expected| expected != target.as_str())
    {
        return Err(ApiError::Missing);
    }
    if let Some(process_id) = &f.process_id {
        if find_process(c, process_id)?.target_id.as_deref() != Some(target.as_str()) {
            return Err(ApiError::Missing);
        }
    }
    let detail = saved_function_detail(c, unit)?;
    let mut content = if view == "cfg" {
        representation(&detail, "control_flow").cloned()
    } else {
        pseudocode(&detail)
    };
    if view == "cfg" {
        if let Some(cfg) = content.as_mut().filter(|cfg| cfg.is_object()) {
            cfg_details(c, &unit, &detail, cfg)?;
        }
    }
    let available = content.is_some();
    Ok(json!({
        "id": id, "target_id": target, "view": view, "name": unit.name, "start_addr": unit.start_addr, "end_addr": unit.end_addr,
        "available": available, "reason": (!available).then_some("representation_missing"),
        "execution_history": false, view: content
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workload_priority_keeps_process_groups_above_pods_without_processes() {
        let group = |name, pod_uid: Option<&str>, has_container, has_unattributed| Workload {
            row: json!({ "id": name, "pod_uid": pod_uid }),
            containers: if has_container {
                BTreeMap::from([(
                    "container-id".to_owned(),
                    vec![json!({ "id": "process-a" })],
                )])
            } else {
                BTreeMap::new()
            },
            unattributed: if has_unattributed {
                vec![json!({ "id": "process-b" })]
            } else {
                Vec::new()
            },
            inventory_has_runtime: false,
        };
        let mut groups = [
            group("residual", Some("pod-a"), false, false),
            group("unknown-pod", None, true, false),
            group("unknown-container", Some("pod-b"), false, true),
            group("process-only", None, false, true),
            group("complete", Some("pod-c"), true, true),
        ];
        groups.sort_by_key(Workload::display_priority);
        assert_eq!(
            groups
                .iter()
                .map(|group| group.row["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "complete",
                "unknown-pod",
                "unknown-container",
                "process-only",
                "residual",
            ]
        );
    }

    #[test]
    fn shared_pod_uid_keeps_only_confirmed_node_relationships() {
        let observation = |node, has_runtime, process: Option<&str>| Workload {
            row: json!({"id": node, "node_id": node, "node_name": node, "pod_uid": "uid", "pod_name": "pod-a"}),
            containers: BTreeMap::new(),
            unattributed: process.into_iter().map(|id| json!({"id": id})).collect(),
            inventory_has_runtime: has_runtime,
        };
        let confirmed = resolve_pod("uid", vec![
            observation("control", false, None),
            observation("worker", false, Some("process-worker")),
        ]);
        assert_eq!(confirmed.row["node_id"], "worker");
        assert_eq!(confirmed.row["observation_ids"], json!(["control"]));
        assert_eq!(confirmed.unattributed, vec![json!({"id": "process-worker"})]);

        let conflicting = resolve_pod("uid", vec![
            observation("control", true, None),
            observation("worker", false, Some("process-worker")),
        ]);
        let residual = resolve_pod("uid", vec![
            observation("worker", false, None),
            observation("control", false, None),
        ]);
        assert_eq!(conflicting.row["id"], residual.row["id"]);
        for group in [conflicting, residual] {
            assert_eq!(group.row["node_id"], Value::Null);
            assert_eq!(group.row["node_name"], Value::Null);
            assert_eq!(group.row["pod_name"], "pod-a");
            assert!(group.containers.is_empty());
            assert!(group.unattributed.is_empty());
        }
    }

    #[test]
    fn workload_names_use_stored_process_metadata() -> anyhow::Result<()> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE TABLE processes (process_key TEXT PRIMARY KEY, container_id TEXT)",
        )?;
        assert!(read_container_names(&conn, &DbCapabilities::inspect(&conn)?)?.is_empty());

        conn.execute_batch(
            "ALTER TABLE processes ADD COLUMN container_name TEXT;
             INSERT INTO processes VALUES ('worker-a:p1', 'abc', ' report-api '),
                 ('worker-a:p2', 'abc', NULL), ('worker-b:p1', 'abc', 'web'),
                 ('worker-a:p3', 'abc', ' '), ('worker-a:p4', NULL, 'unattributed');",
        )?;
        let names = read_container_names(&conn, &DbCapabilities::inspect(&conn)?)?;
        assert_eq!(names.len(), 2);
        let process = |key| json!({ "container_name": names.get(key) });
        let pod = json!("pod_worker_a");
        let container = workload_container(
            &pod,
            "abc",
            vec![process("worker-a:p1"), process("worker-a:p2")],
        );
        assert_eq!(container["container_name"], "report-api");
        assert_eq!(
            workload_container(&pod, "abc", vec![process("worker-a:p2")])["container_name"],
            Value::Null
        );
        assert_eq!(
            workload_container(
                &pod,
                "abc",
                vec![process("worker-a:p1"), process("worker-b:p1")]
            )["container_name"],
            Value::Null
        );
        Ok(())
    }

    #[test]
    fn cfg_previews_match_only_addresses_inside_each_block() {
        let mut cfg = json!({ "blocks": [
            {"start": "0x10", "end": "0x13"}, {"start": "0x13", "end": "0x14"},
            {"start": "0x14", "end": "0x15"}
        ] });
        let instructions = json!([
            {"pc": "0x10", "mnemonic": "mov", "op_str": "rax,0"},
            {"pc": "0x11", "mnemonic": "test", "op_str": "rax,rax"},
            {"pc": "0x12", "mnemonic": "jne", "op_str": "0x13"},
            {"pc": "0x13", "mnemonic": "ret", "op_str": ""}
        ]);
        let goroutines = BTreeMap::from([(0x13, vec!["42".to_string()])]);
        attach_cfg_blocks(&mut cfg, Some(&instructions), &goroutines);
        assert_eq!(cfg["blocks"][0]["assembly"][0]["mnemonic"], "test");
        assert_eq!(cfg["blocks"][0]["assembly"][1]["mnemonic"], "jne");
        assert!(cfg["blocks"][0].get("goroutine_ids").is_none());
        assert_eq!(cfg["blocks"][1]["assembly"][0]["mnemonic"], "ret");
        assert_eq!(cfg["blocks"][1]["goroutine_ids"], json!(["42"]));
        assert!(cfg["blocks"][2].get("assembly").is_none());
    }
}
