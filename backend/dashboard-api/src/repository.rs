use crate::{
    config::Config,
    function_flow::{cfg_edges, has_cfg, listing, read_flow, source_payload, Formats},
    function_focus::{FunctionFocus, Priority},
    ioc_reader,
    routes::{ApiError, ApiResult, Filters},
};
use chrono::{DateTime, Utc};
use rrudrok_storage_v13::{
    parse_hex_addr, ActivityView, AnalysisReader, CaptureNodeView, CodeUnitView, PodView,
    ProcessView, QueryFilter, RunSummaryView, SocketView, StoredFunctionFlow,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Arc,
};

#[derive(Default, Clone, Copy)]
struct CodeCounts {
    units: usize,
    graphs: usize,
    sources: usize,
    unreadable: usize,
    cfg_focus: Option<Priority>,
    source_focus: Option<Priority>,
}

struct CatalogFunction {
    unit: CodeUnitView,
    formats: Formats,
    rank: Option<Priority>,
}

pub struct SharedCatalogData {
    pub summary: RunSummaryView,
    pub run_id: String,
    nodes_list: Vec<CaptureNodeView>,
    node_name_by_id: HashMap<String, String>,
    node_id_by_name: HashMap<String, String>,
    processes: Vec<ProcessView>,
    process_exec_layers: HashMap<(String, String), String>,
    process_by_id: HashMap<String, usize>,
    pods: Vec<PodView>,
    functions: Vec<CatalogFunction>,
    code_counts: HashMap<String, CodeCounts>,
    code_unit_by_id: HashMap<String, usize>,
    code_units_by_target: HashMap<(String, String), Vec<usize>>,
    sockets: Vec<SocketView>,
    activities: Vec<ActivityView>,
    pub(crate) provenance_index: crate::provenance::GraphIndex,
    activity_ev_index: HashMap<i64, (usize, BTreeSet<String>)>,
}

fn process_exec_layers(connection: &rusqlite::Connection) -> anyhow::Result<HashMap<(String, String), String>> {
    if !connection.prepare("SELECT * FROM processes LIMIT 0")?.column_names().contains(&"exec_layer") {
        return Ok(HashMap::new());
    }
    let mut statement = connection.prepare(
        "SELECT node_id, process_key, exec_layer FROM processes WHERE exec_layer IS NOT NULL",
    )?;
    let rows = statement.query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

impl SharedCatalogData {
    pub fn load(config: &Config) -> anyhow::Result<Self> {
        let reader = AnalysisReader::open(&config.case_dir)?;
        Self::load_from_reader(&reader)
    }

    pub fn load_from_reader(reader: &AnalysisReader) -> anyhow::Result<Self> {
        let summary = reader.summary()?;
        anyhow::ensure!(!summary.run_id.is_empty(), "No analysis run identified");
        let run_id = summary.run_id.clone();
        let nodes_list = summary.nodes.clone();
        let mut node_name_by_id = HashMap::new();
        let mut node_id_by_name = HashMap::new();
        for n in &nodes_list {
            node_name_by_id.insert(n.node_id.clone(), n.node_name.clone());
            node_id_by_name.insert(n.node_name.clone(), n.node_id.clone());
        }
        let processes = reader
            .processes(&all(), None, None, None, None, false, false)?
            .items;
        let process_exec_layers = process_exec_layers(reader.connection())?;
        let mut process_by_id = HashMap::with_capacity(processes.len());
        for (idx, p) in processes.iter().enumerate() {
            let nid = if node_name_by_id.contains_key(&p.node_id) {
                p.node_id.as_str()
            } else {
                node_id_by_name
                    .get(&p.node_id)
                    .map_or(p.node_id.as_str(), String::as_str)
            };
            process_by_id.insert(id("process", (nid, &p.process_key)), idx);
        }
        let pods = reader.pods(&all(), None, None)?.items;
        let code_units = reader
            .code_units(&all(), None, None, None, None, None, None)?
            .items;
        let mut code_counts = HashMap::<String, CodeCounts>::new();
        let mut formats_cache = HashMap::new();
        let function_focus = FunctionFocus::load(reader.connection(), &code_units, &processes)?;
        let mut code_unit_by_id = HashMap::with_capacity(code_units.len());
        let mut code_units_by_target = HashMap::<(String, String), Vec<usize>>::new();
        let mut functions = Vec::with_capacity(code_units.len());
        for (idx, unit) in code_units.into_iter().enumerate() {
            let key = scoped_target_id(&unit.node_id, &unit.target_id);
            let rank = function_focus.rank(&key, &unit.unit_id);
            let counts = code_counts.entry(key).or_default();
            counts.units += 1;
            let formats = unit.detail_sha256.as_ref().map_or_else(Formats::default, |digest| {
                let key = (digest.clone(), unit.start_addr.clone(), unit.end_addr.clone());
                *formats_cache.entry(key).or_insert_with(|| {
                    Formats::inspect(reader.connection(), digest, &unit.start_addr, &unit.end_addr)
                })
            });
            if formats.cfg {
                counts.graphs += 1;
                counts.cfg_focus = counts.cfg_focus.into_iter().chain(rank).min();
            }
            if formats.source.is_some() {
                counts.sources += 1;
                counts.source_focus = counts.source_focus.into_iter().chain(rank).min();
            }
            counts.unreadable += usize::from(formats.unreadable);
            code_unit_by_id.insert(
                function_id(&unit.node_id, &unit.target_id, &unit.unit_id),
                idx,
            );
            code_units_by_target
                .entry((unit.node_id.clone(), unit.target_id.clone()))
                .or_default()
                .push(idx);
            functions.push(CatalogFunction { unit, formats, rank });
        }
        let sockets = reader
            .sockets(&all(), None, None, None, None, false, false, false)?
            .items;
        let activities = reader
            .activities(
                &all(),
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                false,
                false,
            )?
            .items;
        let provenance_index = crate::provenance::GraphIndex::load(reader.connection(), &activities)?;
        let mut activity_ev_index: HashMap<i64, (usize, BTreeSet<String>)> = HashMap::new();
        let mut stmt = reader
            .connection()
            .prepare("SELECT activity_id, source_table FROM activity_evidence")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let aid: i64 = r.get(0)?;
            let tbl: String = r.get(1)?;
            let entry = activity_ev_index
                .entry(aid)
                .or_insert_with(|| (0, BTreeSet::new()));
            entry.0 += 1;
            entry.1.insert(tbl);
        }
        drop(rows);
        drop(stmt);

        Ok(Self {
            summary,
            run_id,
            nodes_list,
            node_name_by_id,
            node_id_by_name,
            processes,
            process_exec_layers,
            process_by_id,
            pods,
            functions,
            code_counts,
            code_unit_by_id,
            code_units_by_target,
            sockets,
            activities,
            provenance_index,
            activity_ev_index,
        })
    }
}

pub struct Catalog<'a> {
    pub config: &'a Config,
    pub reader: AnalysisReader,
    pub run_id: String,
    pub shared: Arc<SharedCatalogData>,
}

impl<'a> Catalog<'a> {
    #[allow(dead_code)]
    pub fn open(config: &'a Config) -> anyhow::Result<Self> {
        let reader = AnalysisReader::open(&config.case_dir)?;
        let shared = Arc::new(SharedCatalogData::load_from_reader(&reader)?);
        let run_id = shared.run_id.clone();
        Ok(Self {
            config,
            reader,
            run_id,
            shared,
        })
    }

    pub fn open_shared(config: &'a Config, shared: Arc<SharedCatalogData>) -> anyhow::Result<Self> {
        let reader = AnalysisReader::open(&config.case_dir)?;
        let run_id = shared.run_id.clone();
        Ok(Self {
            config,
            reader,
            run_id,
            shared,
        })
    }

    pub fn nodes(&self) -> &[CaptureNodeView] {
        &self.shared.nodes_list
    }

    pub fn node_id<'b>(&'b self, id_or_name: &'b str) -> &'b str {
        if self.shared.node_name_by_id.contains_key(id_or_name) {
            id_or_name
        } else {
            self.shared
                .node_id_by_name
                .get(id_or_name)
                .map_or(id_or_name, String::as_str)
        }
    }

    pub fn node_name<'b>(&'b self, node_id: &'b str) -> &'b str {
        self.shared
            .node_name_by_id
            .get(node_id)
            .map_or(node_id, String::as_str)
    }

    pub fn matches_node(&self, filter: &Filters, node_id: &str) -> bool {
        filter.node.as_ref().is_none_or(|wanted| {
            let resolved = self.node_id(wanted);
            self.node_id(node_id) == resolved
        })
    }

    pub(crate) fn processes(&self) -> anyhow::Result<&[ProcessView]> {
        Ok(&self.shared.processes)
    }

    pub(crate) fn pods(&self) -> anyhow::Result<&[PodView]> {
        Ok(&self.shared.pods)
    }

    pub(crate) fn sockets(&self) -> anyhow::Result<&[SocketView]> {
        Ok(&self.shared.sockets)
    }

    pub(crate) fn activities(&self) -> &[ActivityView] {
        &self.shared.activities
    }

    pub(crate) fn activity_ev_index(&self) -> &HashMap<i64, (usize, BTreeSet<String>)> {
        &self.shared.activity_ev_index
    }

    pub fn process_id(&self, p: &ProcessView) -> String {
        id("process", (self.node_id(&p.node_id), &p.process_key))
    }

    pub fn process_id_parts(&self, node_id: &str, process_key: &str) -> String {
        id("process", (self.node_id(node_id), process_key))
    }

    pub fn process_row(&self, p: &ProcessView) -> anyhow::Result<Value> {
        let scoped_target = p
            .target_id
            .as_deref()
            .map(|t| scoped_target_id(&p.node_id, t));
        let counts = scoped_target.as_ref()
            .and_then(|t| self.shared.code_counts.get(t))
            .copied()
            .unwrap_or_default();
        let node_name = self.node_name(&p.node_id);
        let parent = p.parent_process_key.as_deref().and_then(|key| {
            self.shared.process_by_id
                .get(&self.process_id_parts(&p.node_id, key))
                .and_then(|&index| self.shared.processes.get(index))
        });
        Ok(json!({
            "id": self.process_id(p),
            "process_key": p.process_key,
            "node_id": p.node_id,
            "node_name": node_name,
            "host_pid": p.host_pid,
            "host_tgid": p.host_tgid,
            "ppid": p.ppid,
            "parent_process": parent.map(|parent| json!({
                "comm": parent.comm,
                "pid": parent.host_pid,
            })),
            "comm": p.comm,
            "exe_path": p.exe_path,
            "exec_layer": self.shared.process_exec_layers.get(&(p.node_id.clone(), p.process_key.clone())),
            "lifecycle": p.lifecycle,
            "target_id": scoped_target,
            "raw_target_id": p.target_id,
            "pod_uid": stored_pod_uid(p.pod_uid.as_deref()),
            "pod_name": p.pod_name,
            "namespace": p.pod_namespace,
            "container_id": p.container_id,
            "container_name": p.container_name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            "code_units": counts.units,
            "cfg_units": counts.graphs,
            "source_units": counts.sources,
            "unreadable_units": counts.unreadable,
            "match_status": p.match_status,
            "runtime_family": p.runtime_family,
            "runtime_version": p.runtime_version,
            "pid": p.host_pid,
            "node": node_name,
            "runtime": p.runtime_family
        }))
    }
}

pub fn scoped_target_id(node_id: &str, target_id: &str) -> String {
    if target_id.starts_with(&format!("{node_id}:")) {
        target_id.to_owned()
    } else {
        format!("{node_id}:{target_id}")
    }
}

pub fn split_scoped_target_id<'a>(c: &Catalog, scoped: &'a str) -> Option<(String, &'a str)> {
    for n in c.nodes() {
        let prefix = format!("{}:", n.node_id);
        if let Some(rest) = scoped.strip_prefix(&prefix) {
            return Some((n.node_id.clone(), rest));
        }
    }
    None
}

pub fn id(prefix: &str, fields: impl Serialize) -> String {
    let hash = Sha256::digest(serde_json::to_vec(&fields).expect("serializable ID fields"));
    format!("{prefix}_{}", hex::encode(hash))
}

pub fn all() -> QueryFilter {
    QueryFilter {
        limit: Some(0),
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
    let s = &c.shared.summary;
    let nodes = c
        .nodes()
        .iter()
        .map(|n| {
            json!({
                "id": n.node_id,
                "name": n.node_name,
                "boot_id": n.boot_id,
                "kernel_release": n.kernel_release
            })
        })
        .collect::<Vec<_>>();
    let windows = c
        .nodes()
        .iter()
        .map(|n| {
            json!({
                "node_id": n.node_id,
                "node_name": n.node_name,
                "atomic": false,
                "policy": n.capture_policy,
                "clock_domain": "utc",
                "started_at": n.capture_started_at.as_deref().and_then(timestamp),
                "finished_at": n.capture_ended_at.as_deref().and_then(timestamp)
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
                .map(|key| (p.node_id.as_str(), key))
        })
        .collect::<std::collections::HashSet<_>>()
        .len();
    let reputation = match ioc_reader::reputation_feature(c.reader.connection()) {
        Ok(feature) => feature,
        Err(error) => {
            eprintln!("Dashboard could not inspect ioc_reputation: {error:#}");
            availability(false, "reputation_unreadable")
        }
    };
    Ok(json!({
        "overall_status": s.overall_status,
        "schema_version": s.schema_version,
        "is_cluster": s.total_nodes > 1,
        "started_at": timestamp(&s.started_at),
        "ended_at": timestamp(&s.finished_at),
        "capture_windows": windows,
        "nodes": nodes,
        "counts": {
            "pods": pod_count,
            "containers": containers,
            "processes": s.counts.processes,
            "sockets": s.counts.sockets,
            "conntrack": s.counts.conntrack,
            "code_units": s.counts.code_units,
            "activities": s.counts.activities
        },
        "features": {
            "workload": availability(true, ""),
            "cfg": availability(c.shared.code_counts.values().any(|c| c.graphs > 0),
                if c.shared.code_counts.values().any(|c| c.unreadable > 0) { "function_detail_unreadable" } else { "code_not_recovered" }),
            "network": availability(true, ""),
            "indicators": availability(true, ""),
            "provenance": availability(s.counts.activities > 0, "activities_not_stored"),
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
    node_id: &str,
    uid: Option<&str>,
    name: Option<&str>,
    namespace: Option<&str>,
) -> Workload {
    let node_name = c.node_name(node_id);
    Workload {
        row: json!({
            "id": id("pod", (node_id, uid)),
            "node_id": node_id,
            "node_name": node_name,
            "pod_uid": uid,
            "pod_name": name,
            "namespace": namespace
        }),
        containers: BTreeMap::new(),
        unattributed: Vec::new(),
        inventory_has_runtime: false,
    }
}

fn resolve_pod(uid: &str, mut observations: Vec<Workload>) -> Vec<Workload> {
    let observation_ids = observations
        .iter()
        .map(|group| group.row["id"].clone())
        .collect::<Vec<_>>();
    let mut owners = observations
        .iter()
        .enumerate()
        .filter(|(_, group)| group.has_node_evidence())
        .map(|(index, _)| index);
    let owner = owners.next();
    if owners.next().is_some() {
        let conflict_id = id("pod", uid);
        return observations
            .into_iter()
            .filter(Workload::has_node_evidence)
            .map(|mut group| {
                group.row["conflict_id"] = json!(conflict_id);
                group
            })
            .collect();
    }
    let mut group = if let Some(index) = owner {
        observations.swap_remove(index)
    } else {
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
                "id": id("pod", uid),
                "node_id": null,
                "node_name": null,
                "pod_uid": uid,
                "pod_name": shared_field("pod_name"),
                "namespace": shared_field("namespace"),
                "pod_ip": shared_field("pod_ip"),
                "state": shared_field("state")
            }),
            containers: BTreeMap::new(),
            unattributed: Vec::new(),
            inventory_has_runtime: false,
        }
    };
    group.row["observation_ids"] = Value::Array(
        observation_ids
            .into_iter()
            .filter(|id| id != &group.row["id"])
            .collect(),
    );
    vec![group]
}

fn pod_sandbox_id(
    pause_pid: Option<i64>,
    containers: &BTreeMap<String, Vec<Value>>,
) -> Option<&str> {
    let pause_pid = pause_pid.filter(|pid| *pid > 0)?;
    let mut matches = containers.iter().filter(|(_, processes)| {
        processes.iter().any(|process| {
            process["lifecycle"] == "live"
                && process["host_pid"].as_i64() == Some(pause_pid)
                && (process["comm"] == "pause"
                    || process["exe_path"]
                        .as_str()
                        .is_some_and(|path| path.ends_with("/pause")))
        })
    });
    let (container_id, _) = matches.next()?;
    matches.next().is_none().then_some(container_id.as_str())
}

fn single_app_name<'a>(
    inventory: &'a Value,
    containers: &BTreeMap<String, Vec<Value>>,
    sandbox: Option<&str>,
) -> Option<&'a str> {
    // The flat inventory mixes IDs and names without pairing them.
    if sandbox.is_none() || containers.len() != 2 {
        return None;
    }
    let fields = inventory.as_array()?;
    if fields.len() != 3
        || !containers.keys().all(|id| {
            fields
                .iter()
                .any(|field| field.as_str() == Some(id.as_str()))
        })
    {
        return None;
    }
    let name = fields
        .iter()
        .filter_map(Value::as_str)
        .find(|field| !containers.contains_key(*field))?;
    let valid = !name.is_empty()
        && name.len() <= 63
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    valid.then_some(name)
}

fn workload_container(
    pod_id: &Value,
    container_id: &str,
    processes: &[Value],
    is_pod_sandbox: bool,
    inventory_name: Option<&str>,
) -> Value {
    let mut names = processes
        .iter()
        .filter_map(|p| p["container_name"].as_str());
    let recorded_name = names.next();
    let name = match recorded_name {
        Some(first) => names.all(|other| other == first).then_some(first),
        None if !is_pod_sandbox => inventory_name,
        None => None,
    };
    json!({
        "id": id("container", (pod_id, container_id)),
        "container_id": container_id,
        "container_name": name,
        "name_from_pod_inventory": recorded_name.is_none() && name.is_some(),
        "is_pod_sandbox": is_pod_sandbox,
        "processes": processes
    })
}

pub fn workloads(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let mut groups = BTreeMap::new();
    let matches_pod = |uid| {
        f.pod_uid
            .as_deref()
            .is_none_or(|filter| Some(filter) == uid)
    };
    let mut pod_inventory = BTreeMap::new();
    for pod in c.pods()? {
        let Some(uid) = stored_pod_uid(Some(&pod.pod_uid)).filter(|uid| matches_pod(Some(uid)))
        else {
            continue;
        };
        let node = pod.node_id.as_str();
        let mut group = workload(
            c,
            node,
            Some(uid),
            pod.pod_name.as_deref(),
            pod.pod_namespace.as_deref(),
        );
        group.row["pod_ip"] = json!(pod.pod_ip);
        group.row["state"] = json!(pod.state);
        group.inventory_has_runtime = pod.live_proc_count > 0
            || pod.target_count > 0
            || pod.pause_pid.is_some_and(|pid| pid > 0);
        groups.insert((Some(uid), node), group);
        pod_inventory.insert((uid, node), pod);
    }
    for p in c.processes()? {
        let uid = stored_pod_uid(p.pod_uid.as_deref());
        if !matches_pod(uid) {
            continue;
        }
        let group = groups.entry((uid, p.node_id.as_str())).or_insert_with(|| {
            workload(
                c,
                &p.node_id,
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
            .flat_map(|(uid, groups)| resolve_pod(uid, groups)),
    );
    ordered.retain(|group| {
        f.node.as_deref().is_none_or(|node| {
            let wanted = c.node_id(node);
            group.row["node_id"].as_str() == Some(wanted)
        })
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
        let inventory = row["pod_uid"]
            .as_str()
            .zip(row["node_id"].as_str())
            .and_then(|key| pod_inventory.get(&key));
        let sandbox = pod_sandbox_id(inventory.and_then(|pod| pod.pause_pid), &containers);
        let inventory_name =
            inventory.and_then(|pod| single_app_name(&pod.containers, &containers, sandbox));
        row["containers"] = json!(containers
            .iter()
            .map(|(cid, processes)| {
                workload_container(
                    &row["id"],
                    cid,
                    processes,
                    sandbox == Some(cid.as_str()),
                    inventory_name,
                )
            })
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
            c.matches_node(f, &p.node_id)
                && f.pod_uid
                    .as_ref()
                    .is_none_or(|uid| p.pod_uid.as_ref() == Some(uid))
                && f.has_target
                    .is_none_or(|required| p.target_id.is_some() == required)
        })
        .map(|p| c.process_row(p))
        .collect::<anyhow::Result<Vec<_>>>()?;
    if matches!(f.view.as_deref(), Some("cfg" | "pseudocode")) {
        let graph_view = f.view.as_deref() == Some("cfg");
        rows.sort_by_key(|row| {
            let counts = row["target_id"].as_str()
                .and_then(|id| c.shared.code_counts.get(id)).copied().unwrap_or_default();
            let (count, rank) = if graph_view {
                (counts.graphs, counts.cfg_focus)
            } else {
                (counts.sources, counts.source_focus)
            };
            let order = match (f.scope.as_deref(), rank) {
                (Some("key"), None) => 2,
                (Some("key"), Some(Priority::ThreadPc)) => 1,
                _ => 0,
            };
            (count == 0, count == 0 && counts.unreadable == 0 && counts.sources == 0, order)
        });
    }
    Ok(f.page(rows))
}

pub fn find_process(c: &Catalog, process_id: &str) -> Result<ProcessView, ApiError> {
    c.shared
        .process_by_id
        .get(process_id)
        .and_then(|&idx| c.shared.processes.get(idx))
        .cloned()
        .ok_or(ApiError::Missing)
}

pub fn process(c: &Catalog, _: &Filters, id: Option<&str>) -> ApiResult {
    Ok(c.process_row(&find_process(c, selected(id)?)?)?)
}

pub(crate) fn function_id(node_id: &str, target_id: &str, unit_id: &str) -> String {
    id("function", (node_id, target_id, unit_id))
}

pub fn functions(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let target_param = f.target_id.as_ref().ok_or(ApiError::Invalid)?;
    let (wanted_node, raw_target) = match split_scoped_target_id(c, target_param) {
        Some((nid, raw)) => (Some(nid), raw.to_string()),
        None => (
            f.node.as_deref().map(|n| c.node_id(n).to_string()),
            target_param.clone(),
        ),
    };
    let exists = c.processes()?.iter().any(|p| {
        p.target_id.as_deref() == Some(raw_target.as_str())
            && wanted_node.as_deref().is_none_or(|n| p.node_id == n)
    });
    if !exists {
        return Err(ApiError::Missing);
    }
    let mut matched_units: Vec<&CatalogFunction> = if let Some(ref node) = wanted_node {
        c.shared
            .code_units_by_target
            .get(&(node.clone(), raw_target.clone()))
            .map(|indices| {
                indices
                    .iter()
                    .filter_map(|&idx| c.shared.functions.get(idx))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        c.shared
            .functions
            .iter()
            .filter(|f| f.unit.target_id == raw_target)
            .collect()
    };
    if f.view.as_deref() == Some("investigation") {
        return investigation_page(c, f, &matched_units);
    }
    let unreadable_total = matched_units.iter().filter(|u| u.formats.unreadable).count();
    match f.view.as_deref() {
        Some("cfg") => matched_units.retain(|u| u.formats.cfg),
        Some("pseudocode") => matched_units.retain(|u| u.formats.source.is_some()),
        _ => {}
    }
    Filters::require_values(f.scope.as_deref(), &["key", "all"])?;
    let unfiltered_total = matched_units.len();
    if f.scope.as_deref() == Some("key") {
        matched_units.retain(|u| u.rank.is_some());
        matched_units.sort_by(|a, b| {
            (a.rank, &a.unit.name, &a.unit.unit_id).cmp(&(b.rank, &b.unit.name, &b.unit.unit_id))
        });
    }
    let mut page = f.map_page(matched_units, |entry| {
        let unit = &entry.unit;
        let scoped = scoped_target_id(&unit.node_id, &unit.target_id);
        let mut reps = Vec::new();
        let formats = entry.formats;
        if formats.cfg {
            let status = if formats.cfg_partial { "partial" } else { &unit.status };
            reps.push(format!("control_flow:{status}"));
        }
        if let Some(kind) = formats.source {
            reps.push(format!("{kind}:{}", unit.status));
        }
        json!({
            "id": function_id(&unit.node_id, &unit.target_id, &unit.unit_id),
            "node_id": unit.node_id,
            "node_name": c.node_name(&unit.node_id),
            "unit_id": unit.unit_id,
            "target_id": scoped,
            "name": unit.name,
            "dialect": unit.dialect,
            "start_addr": unit.start_addr,
            "end_addr": unit.end_addr,
            "source_file": unit.source_file,
            "source_line": unit.source_line,
            "representations": reps
        })
    });
    page["unfiltered_total"] = json!(unfiltered_total);
    page["unreadable_total"] = json!(unreadable_total);
    Ok(page)
}

fn build_cfg_payload(
    c: &Catalog,
    unit: &CodeUnitView,
    flow: &StoredFunctionFlow,
) -> anyhow::Result<Value> {
    let mut goroutines = BTreeMap::<u64, Vec<String>>::new();
    let mut stmt = c.reader.connection().prepare(
        "SELECT top_pc_be, goid FROM goroutines
         WHERE node_id = ?1 AND target_id = ?2 AND top_pc_be IS NOT NULL",
    )?;
    let mut rows = stmt.query([&unit.node_id, &unit.target_id])?;
    while let Some(row) = rows.next()? {
        let blob: Vec<u8> = row.get(0)?;
        if let Some(pc) = rrudrok_storage_v13::blob_to_addr(&blob) {
            let goid: i64 = row.get(1)?;
            goroutines.entry(pc).or_default().push(goid.to_string());
        }
    }

    let assembly = flow
        .disassembly_text
        .as_deref()
        .map(listing::instructions)
        .unwrap_or_default();

    let blocks: Vec<Value> = flow
        .blocks
        .iter()
        .map(|b| {
            let mut obj = json!({
                "start": b.start,
                "end": b.end,
                "instructions": b.instructions,
                "terminator": b.terminator
            });
            if let Some(start) = parse_hex_addr(&b.start) {
                let last = parse_hex_addr(&b.end)
                    .and_then(|e| e.checked_sub(1))
                    .unwrap_or(start);
                if last >= start {
                    let mut snippet = assembly
                        .range(start..=last)
                        .rev()
                        .take(2)
                        .map(|(_, insn)| json!({"mnemonic": insn.mnemonic, "operands": insn.operands}))
                        .collect::<Vec<_>>();
                    if !snippet.is_empty() {
                        snippet.reverse();
                        obj["assembly"] = json!(snippet);
                    }
                    let goids = goroutines
                        .range(start..=last)
                        .flat_map(|(_, ids)| ids.iter().cloned())
                        .collect::<BTreeSet<_>>();
                    if !goids.is_empty() {
                        obj["goroutine_ids"] = json!(goids);
                    }
                }
            }
            obj
        })
        .collect();

    let (edges, closed) = cfg_edges(flow, &unit.start_addr, &unit.end_addr);

    let calls = saved_calls(flow);

    Ok(json!({
        "blocks": blocks,
        "edges": edges,
        "calls": calls,
        "cfg_closed": closed,
        "record_id": unit.detail_sha256
    }))
}

fn saved_calls(flow: &StoredFunctionFlow) -> Vec<Value> {
    #[derive(Serialize)]
    struct Argument<'a> {
        position: usize,
        status: &'a str,
        expression: Option<String>,
    }

    flow.calls
        .iter()
        .map(|call| {
            let arguments: Vec<_> = call.arguments.iter().enumerate()
                .map(|(index, arg)| Argument {
                    position: arg.input_use.as_ref().map_or(index + 1, |input| input.slot),
                    status: &arg.status,
                    expression: match &arg.captured_text {
                        Some(text) => Some(serde_json::to_string(text).expect("serializable string")),
                        None => arg.value.clone(),
                    },
                })
                .collect();
            let args: Vec<_> = arguments.iter().map(|a| &a.expression).collect();
            json!({
                "pc":call.pc, "target":call.target, "target_name":call.target_name,
                "args":args, "arg_status":call.arg_status, "arguments":arguments,
                "arg_candidates":call.legacy_arg_candidates
            })
        })
        .collect::<Vec<_>>()
}

// Limit the combined saved representations, including unusually large recovered functions.
fn investigation_page(c: &Catalog, f: &Filters, units: &[&CatalogFunction]) -> ApiResult {
    const BUDGET: usize = 3 * 1024 * 1024;
    let eligible: Vec<_> = units
        .iter()
        .filter_map(|entry| Some((&entry.unit, entry.unit.detail_sha256.as_deref()?)))
        .collect();
    let offset = f.offset.unwrap_or(0);
    let limit = f.limit.unwrap_or(100);
    let mut items = Vec::new();
    let mut bytes = 0;
    for &(unit, digest) in eligible.iter().skip(offset).take(limit) {
        let flow = read_flow(c.reader.connection(), digest);
        let mut item = json!({ "id":function_id(&unit.node_id,&unit.target_id,&unit.unit_id),
            "target_id":scoped_target_id(&unit.node_id,&unit.target_id), "name":unit.name,
            "start_addr":unit.start_addr, "end_addr":unit.end_addr,
            "complete":flow.is_ok(), "pseudocode":null, "cfg":null });
        if let Ok(flow) = flow {
            item["pseudocode"] = json!(source_payload(&flow));
            if has_cfg(&flow) || !flow.calls.is_empty() {
                let calls = saved_calls(&flow);
                let (edges, closed) = cfg_edges(&flow, &unit.start_addr, &unit.end_addr);
                item["cfg"] = json!({"calls":calls, "blocks":flow.blocks, "edges":edges, "cfg_closed":closed});
            }
        } else {
            item["reason"] = json!("function_detail_unreadable");
        }
        let mut size = serde_json::to_vec(&item)?.len() + 1;
        if size > BUDGET {
            item["complete"] = json!(false);
            item["reason"] = json!("function_detail_too_large");
            item["cfg"] = Value::Null;
            item["pseudocode"] = Value::Null;
            size = serde_json::to_vec(&item)?.len() + 1;
        }
        if bytes + size > BUDGET && !items.is_empty() {
            break;
        }
        bytes += size;
        items.push(item);
    }
    Ok(json!({"items":items,"total":eligible.len(),"offset":offset,"limit":limit}))
}

pub fn function(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    let id = selected(id)?;
    let view = f.view.as_deref().unwrap_or("cfg");
    Filters::require_values(Some(view), &["cfg", "pseudocode"])?;
    let unit = c
        .shared
        .code_unit_by_id
        .get(id)
        .and_then(|&idx| c.shared.functions.get(idx).map(|entry| &entry.unit))
        .ok_or(ApiError::Missing)?;
    let scoped = scoped_target_id(&unit.node_id, &unit.target_id);
    if f.target_id
        .as_deref()
        .is_some_and(|expected| expected != scoped && expected != unit.target_id)
    {
        return Err(ApiError::Missing);
    }
    if let Some(process_id) = &f.process_id {
        let p = find_process(c, process_id)?;
        if p.node_id != unit.node_id || p.target_id.as_deref() != Some(unit.target_id.as_str()) {
            return Err(ApiError::Missing);
        }
    }
    let flow = unit.detail_sha256.as_deref()
        .map(|digest| read_flow(c.reader.connection(), digest))
        .transpose()?;
    let content = match flow {
        Some(flow) if view == "cfg" => {
            if !has_cfg(&flow) {
                None
            } else {
                Some(build_cfg_payload(c, unit, &flow)?)
            }
        }
        Some(flow) => source_payload(&flow),
        None => None,
    };
    let available = content.is_some();
    Ok(json!({
        "id": id,
        "target_id": scoped,
        "view": view,
        "name": unit.name,
        "start_addr": unit.start_addr,
        "end_addr": unit.end_addr,
        "available": available,
        "reason": (!available).then_some("representation_missing"),
        "execution_history": false,
        view: content
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_layers_keep_node_identity_and_accept_older_results() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE processes (node_id TEXT, process_key TEXT);").unwrap();
        assert!(process_exec_layers(&connection).unwrap().is_empty());
        connection.execute_batch(
            "ALTER TABLE processes ADD COLUMN exec_layer TEXT;
             INSERT INTO processes VALUES ('node-a', '1:10', 'overlay_lower');
             INSERT INTO processes VALUES ('node-b', '1:10', 'overlay_upper');
             INSERT INTO processes VALUES ('node-a', '2:20', NULL);",
        ).unwrap();
        let layers = process_exec_layers(&connection).unwrap();
        assert_eq!(layers.len(), 2);
        assert_eq!(layers[&("node-a".into(), "1:10".into())], "overlay_lower");
        assert_eq!(layers[&("node-b".into(), "1:10".into())], "overlay_upper");
        assert!(!layers.contains_key(&("node-a".into(), "2:20".into())));
    }

    #[test]
    fn function_pagination_renders_only_the_requested_rows() {
        for (offset, expected) in [(1, vec![1, 2]), (3, vec![3]), (4, vec![])] {
            let filters = Filters {
                limit: Some(2),
                offset: Some(offset),
                ..Default::default()
            };
            let mut rendered = Vec::new();
            let page = filters.map_page(vec![0, 1, 2, 3], |row| {
                rendered.push(row);
                json!(row)
            });
            assert_eq!(rendered, expected);
            assert_eq!(
                page,
                json!({"items": expected, "total": 4, "limit": 2, "offset": offset})
            );
        }
    }

    #[test]
    fn cfg_preview_extracts_the_mnemonic_and_preserves_operand_spacing() {
        let map = listing::instructions(
            "0x40100b:  4885c0                 test rax,rax\n0x40100e:  7402  je short 0x401012\n\
             0x401010:  c3  ret\n0x401011: fadd st(0), st(1)\n0x401013: add eax, 2\n0x401016: 7402\n\
             0x401018: f00fb111  lock cmpxchg [rcx],edx\n0x40101c: xacquire lock add [rax],ecx",
        );
        let fields = |pc| (map[&pc].mnemonic, map[&pc].operands);
        assert_eq!(fields(0x40100b), ("test", "rax,rax"));
        assert_eq!(fields(0x40100e), ("je", "short 0x401012"));
        assert_eq!(fields(0x401010), ("ret", ""));
        assert_eq!(fields(0x401011), ("fadd", "st(0), st(1)"));
        assert_eq!(fields(0x401013), ("add", "eax, 2"));
        assert!(!map.contains_key(&0x401016));
        assert_eq!(fields(0x401018), ("lock cmpxchg", "[rcx],edx"));
        assert_eq!(fields(0x40101c), ("xacquire lock add", "[rax],ecx"));
    }

    #[test]
    fn workload_container_names_require_unambiguous_inventory_or_direct_evidence() {
        let pod = json!("pod-id");
        let containers = BTreeMap::from([
            (
                "sandbox-id".to_owned(),
                vec![json!({"host_pid": 20, "lifecycle": "live", "comm": "pause"})],
            ),
            (
                "app-id".to_owned(),
                vec![json!({"host_pid": 21, "lifecycle": "live", "comm": "event-collector"})],
            ),
        ]);
        let inventory = json!(["app-id", "collector", "sandbox-id"]);
        let sandbox = pod_sandbox_id(Some(20), &containers);
        let name = single_app_name(&inventory, &containers, sandbox);
        assert_eq!(sandbox, Some("sandbox-id"));
        assert_eq!(name, Some("collector"));
        let app = workload_container(&pod, "app-id", &containers["app-id"], false, name);
        assert_eq!(app["container_name"], "collector");
        assert_eq!(app["name_from_pod_inventory"], true);
        let sandbox_row =
            workload_container(&pod, "sandbox-id", &containers["sandbox-id"], true, name);
        assert_eq!(sandbox_row["container_name"], Value::Null);
        assert_eq!(sandbox_row["is_pod_sandbox"], true);
        assert_eq!(pod_sandbox_id(Some(21), &containers), None);
        assert_eq!(single_app_name(&inventory, &containers, None), None);
        assert_eq!(
            single_app_name(
                &json!(["sandbox-id", "unknown-id", "collector"]),
                &containers,
                sandbox
            ),
            None
        );
        assert_eq!(
            single_app_name(
                &json!(["app-id", "collector", "sandbox-id", "sidecar"]),
                &containers,
                sandbox
            ),
            None
        );
        let direct = json!({"container_name": "recorded-name"});
        let row = workload_container(&pod, "app-id", std::slice::from_ref(&direct), false, name);
        assert_eq!(row["container_name"], "recorded-name");
        assert_eq!(row["name_from_pod_inventory"], false);
        let conflict = workload_container(
            &pod,
            "app-id",
            &[direct, json!({"container_name": "other-name"})],
            false,
            name,
        );
        assert_eq!(conflict["container_name"], Value::Null);
    }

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
        let mut resolved = resolve_pod(
            "uid",
            vec![
                observation("control", false, None),
                observation("worker", false, Some("process-worker")),
            ],
        );
        assert_eq!(resolved.len(), 1);
        let confirmed = resolved.remove(0);
        assert_eq!(confirmed.row["node_id"], "worker");
        assert_eq!(confirmed.row["observation_ids"], json!(["control"]));
        assert_eq!(
            confirmed.unattributed,
            vec![json!({"id": "process-worker"})]
        );
    }

    #[test]
    fn shared_pod_uid_preserves_children_per_node_when_runtime_evidence_conflicts() {
        let observation = |node: &str, processes: Vec<Value>, unattributed: Vec<Value>| Workload {
            row: json!({"id": node, "node_id": node, "pod_uid": "uid"}),
            containers: if processes.is_empty() {
                BTreeMap::new()
            } else {
                BTreeMap::from([("same-container-id".to_owned(), processes)])
            },
            unattributed,
            inventory_has_runtime: false,
        };
        let process_a = json!({"id": "process-a"});
        let process_b = json!({"id": "process-b"});
        let unattributed = json!({"id": "unattributed-b"});
        let resolved = resolve_pod(
            "uid",
            vec![
                observation("node-a", vec![process_a.clone()], Vec::new()),
                observation("node-b", vec![process_b.clone()], vec![unattributed.clone()]),
                observation("inventory-only", Vec::new(), Vec::new()),
            ],
        );
        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved[0].row["node_id"], "node-a");
        assert_eq!(resolved[0].containers["same-container-id"], [process_a]);
        assert!(resolved[0].unattributed.is_empty());
        assert_eq!(resolved[1].row["node_id"], "node-b");
        assert_eq!(resolved[1].containers["same-container-id"], [process_b]);
        assert_eq!(resolved[1].unattributed, [unattributed]);
        assert_eq!(resolved[0].row["conflict_id"], json!(id("pod", "uid")));
        assert_eq!(resolved[0].row["conflict_id"], resolved[1].row["conflict_id"]);
    }
}
