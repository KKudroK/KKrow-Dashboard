use super::{selection, Node};
use crate::{
    repository::{self, Catalog},
    routes::{ApiResult, Filters},
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

pub(crate) mod activity;
mod observations;

const REQUEST_STATE: &str = "CASE WHEN json_valid(basis_json) THEN
    CASE
        WHEN json_extract(basis_json,'$.request_state')='current' THEN 'current'
        WHEN json_extract(basis_json,'$.request_state')='not_current'
            AND json_extract(basis_json,'$.protocol') IN ('HTTP/1.0','HTTP/1.1')
            AND json_type(basis_json,'$.response_address')='text'
            AND json_type(basis_json,'$.current_response')='text'
            AND json_extract(basis_json,'$.response_address')<>json_extract(basis_json,'$.current_response')
        THEN 'not_current'
        ELSE 'unknown'
    END
    ELSE 'unknown' END";

struct Requests<'a> {
    node: Node<'a>,
    where_clause: String,
    columns: String,
    order_by: String,
}

impl<'a> Requests<'a> {
    fn new(node: Node<'a>) -> Option<Self> {
        let has = |name: &'static str| node.caps.has_col("session_buffers", name);
        if !node.caps.has_table("session_buffers") || !has("session_id") || !has("source_kind") {
            return None;
        }
        let state = if has("basis_json") {
            REQUEST_STATE
        } else {
            "'unknown'"
        };
        let column = |name: &'static str| {
            if has(name) {
                name.to_owned()
            } else {
                "NULL".to_owned()
            }
        };
        let where_clause = format!(
            "FROM session_buffers WHERE source_kind='go_http_request'
                AND (?1 IS NULL OR {process}=?1) AND (?2 IS NULL OR {pod}=?2) AND ({state})=?3",
            process = column("process_key"),
            pod = column("pod_uid"),
        );
        let fields = [
            "session_id",
            "process_key",
            "target_id",
            "host_pid",
            "comm",
            "pod_uid",
            "pod_name",
            "pod_namespace",
            "method_or_status",
            "path_or_uri",
            "protocol",
            "address_or_offset",
            "fd",
            "sock_address",
            "local_endpoint",
            "remote_endpoint",
            "peer_pod_uid",
            "peer_pod_name",
            "peer_node",
            "basis_json",
        ];
        let columns = fields
            .into_iter()
            .map(|name| format!("'{name}',{}", column(name)))
            .collect::<Vec<_>>()
            .join(",");
        let order_by = ["pod_namespace", "pod_name", "path_or_uri", "session_id"]
            .into_iter()
            .map(column)
            .collect::<Vec<_>>()
            .join(",");
        Some(Self {
            node,
            where_clause,
            columns,
            order_by,
        })
    }
}

pub fn requests(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let selected = selection(c, f)?;
    let sources: Vec<_> = selected
        .nodes
        .into_iter()
        .filter_map(Requests::new)
        .collect();
    let limit = f.limit.unwrap_or(50);
    let offset = f.offset.unwrap_or(0);
    let mut total = 0usize;
    let mut skip = offset;
    let mut items = Vec::new();
    // Iterate in display order, counting each node's rows without loading discarded evidence.
    for state in ["current", "not_current", "unknown"] {
        for source in &sources {
            let db = source.node.db;
            let filter = params![selected.process_key.as_deref(), f.pod_uid.as_deref(), state];
            let count: usize = db.query_row(
                &format!("SELECT count(*) {}", source.where_clause),
                filter,
                |row| row.get(0),
            )?;
            total += count;
            if skip >= count {
                skip -= count;
                continue;
            }
            if items.len() == limit {
                continue;
            }
            let remaining = limit - items.len();
            let mut stmt = db.prepare(&format!(
                "SELECT json_object({}) {} ORDER BY {} LIMIT ?4 OFFSET ?5",
                source.columns, source.where_clause, source.order_by,
            ))?;
            let mut rows = stmt.query(params![
                selected.process_key.as_deref(),
                f.pod_uid.as_deref(),
                state,
                remaining,
                skip,
            ])?;
            let kernel = kernel_input(&source.node)?;
            while let Some(row) = rows.next()? {
                let record: Value = serde_json::from_str(&row.get::<_, String>(0)?)?;
                items.push(request_item(c, &source.node, &record, state, &kernel)?);
            }
            skip = 0;
        }
    }
    Ok(json!({
        "status": if sources.is_empty() { "unavailable" } else { "available" },
        "items": items, "total": total, "limit": limit, "offset": offset,
    }))
}

fn request_item(
    c: &Catalog,
    node: &Node<'_>,
    r: &Value,
    state: &str,
    kernel: &Value,
) -> anyhow::Result<Value> {
    let basis: Value = r["basis_json"]
        .as_str()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or(Value::Null);
    let target_id = r["target_id"].as_str();
    let process_key = r["process_key"].as_str();
    let process = process_metadata(node, process_key, target_id)?;
    let process_id = process.as_ref().and_then(|_| process_key).map(|key| {
        let key = if node.merged {
            format!("{}:{key}", node.id)
        } else {
            key.to_string()
        };
        repository::id("process", (&node.id, key))
    });
    let goid = (state == "current")
        .then(|| basis["goid"].as_u64())
        .flatten();
    let (goroutine_status, wait_reason, top_function) = goroutine(node, target_id, goid)?;
    let socket_linked = state == "current"
        && basis["socket_status"] == "linked"
        && r["fd"].as_i64().is_some()
        && r["sock_address"].as_str().is_some();
    let peer_linked = socket_linked
        && r["peer_pod_uid"]
            .as_str()
            .is_some_and(|uid| !uid.is_empty());
    let core = match process.as_ref().and_then(|(_, core)| core.as_deref()) {
        Some(id) => input(node, "poddump_core", Some(id))?,
        None => None,
    };
    let message = observations::message(
        &c.reader,
        node,
        r,
        &basis,
        core.as_ref().map(|input| input.id.as_str()),
    )?;
    let process_observations = observations::process(node, process.as_ref().and(process_key))?;
    let stack_references: Vec<_> = basis["stack_references"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|reference| {
            Some(json!({
                "goid": reference["goid"].as_u64()?,
                "request_slots": slot_addresses(&reference["request_slots"]),
                "response_slots": slot_addresses(&reference["response_slots"]),
            }))
        })
        .collect();
    let reasons = json!({
        "request_state": basis["request_state"].as_str(),
        "request": basis["basis"].as_str(),
        "goroutine": basis["goroutine_basis"].as_str(),
        "socket": basis["kernel_match_basis"].as_str(),
        "peer": basis["peer_basis"].as_str(),
        "stack_references": stack_references,
    });
    Ok(json!({
        "id": repository::id("request", (&node.id, &r["session_id"])),
        "record_id": r["session_id"],
        "node_id": node.id, "node_name": node.name,
        "process_id": process_id, "host_pid": r["host_pid"], "comm": r["comm"],
        "pod_uid": r["pod_uid"], "pod_name": r["pod_name"], "pod_namespace": r["pod_namespace"],
        "runtime_version": process.and_then(|(version, _)| version),
        "method": r["method_or_status"], "path": r["path_or_uri"],
        "protocol": basis["protocol"].as_str().or_else(|| r["protocol"].as_str()),
        "request_state": state, "socket_status": basis["socket_status"].as_str(),
        "request_address": basis["request_address"].as_str().or_else(|| r["address_or_offset"].as_str()),
        "response_address": basis["response_address"].as_str(),
        "connection_address": basis["connection_address"].as_str(),
        "current_response": basis["current_response"].as_str(),
        "goid": goid, "goroutine_status": goroutine_status, "top_function": top_function,
        "wait_reason": wait_reason,
        "fd": socket_linked.then_some(&r["fd"]),
        "socket_address": socket_linked.then_some(&r["sock_address"]),
        "local_endpoint": socket_linked.then_some(&r["local_endpoint"]),
        "remote_endpoint": socket_linked.then_some(&r["remote_endpoint"]),
        "peer_pod_uid": peer_linked.then_some(&r["peer_pod_uid"]),
        "peer_pod_name": peer_linked.then_some(&r["peer_pod_name"]),
        "peer_node": peer_linked.then_some(&r["peer_node"]),
        "core": core, "kernel": kernel,
        "message": message,
        "process_observations": process_observations,
        "basis": reasons,
    }))
}

fn slot_addresses(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

fn optional_column(node: &Node<'_>, table: &str, column: &'static str) -> &'static str {
    if node.caps.has_col(table, column) {
        column
    } else {
        "NULL"
    }
}

type ProcessMetadata = (Option<String>, Option<String>);

fn process_metadata(
    node: &Node<'_>,
    key: Option<&str>,
    target: Option<&str>,
) -> anyhow::Result<Option<ProcessMetadata>> {
    let table = "processes";
    if key.is_none() || !node.caps.has_table(table) || !node.caps.has_col(table, "process_key") {
        return Ok(None);
    }
    let version = optional_column(node, table, "runtime_version");
    let core = optional_column(node, table, "core_input_id");
    let target_column = optional_column(node, table, "target_id");
    Ok(node.db.query_row(
        &format!("SELECT {version}, {core} FROM processes WHERE process_key=?1 AND {target_column} IS ?2"),
        params![key, target],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?)
}

type GoroutineMetadata = (Option<String>, Option<String>, Option<String>);

fn goroutine(
    node: &Node<'_>,
    target: Option<&str>,
    goid: Option<u64>,
) -> anyhow::Result<GoroutineMetadata> {
    let table = "goroutines";
    let (Some(target), Some(goid)) = (target, goid) else {
        return Ok(Default::default());
    };
    if !node.caps.has_table(table)
        || !node.caps.has_col(table, "target_id")
        || !node.caps.has_col(table, "goid")
    {
        return Ok(Default::default());
    }
    let status = optional_column(node, table, "status_label");
    let wait = optional_column(node, table, "waitreason");
    let top = optional_column(node, table, "top_func_name");
    let mut stmt = node.db.prepare(&format!(
        "SELECT {status}, {wait}, {top} FROM goroutines
         WHERE target_id=?1 AND goid=?2 AND coalesce({status},'') NOT IN ('_Gdead','dead') LIMIT 2",
    ))?;
    let mut rows = stmt.query(params![target, goid.to_string()])?;
    let Some(row) = rows.next()? else {
        return Ok(Default::default());
    };
    let found = (row.get(0)?, row.get(1)?, row.get(2)?);
    if rows.next()?.is_some() {
        return Ok(Default::default());
    }
    Ok(found)
}

#[derive(serde::Serialize)]
struct Input {
    id: String,
    started_at: Option<String>,
    ended_at: Option<String>,
}

fn input(node: &Node<'_>, kind: &str, id: Option<&str>) -> anyhow::Result<Option<Input>> {
    let table = "inputs";
    if !node.caps.has_table(table)
        || !node.caps.has_col(table, "input_id")
        || !node.caps.has_col(table, "input_kind")
    {
        return Ok(None);
    }
    let start = optional_column(node, table, "captured_started_at");
    let end = optional_column(node, table, "captured_ended_at");
    let mut stmt = node.db.prepare(&format!(
        "SELECT input_id,{start},{end} FROM inputs WHERE input_kind=?1 AND (?2 IS NULL OR input_id=?2) LIMIT 2",
    ))?;
    let mut rows = stmt.query(params![kind, id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let found = Input {
        id: row.get(0)?,
        started_at: row.get(1)?,
        ended_at: row.get(2)?,
    };
    Ok(if rows.next()?.is_none() {
        Some(found)
    } else {
        None
    })
}

fn kernel_input(node: &Node<'_>) -> anyhow::Result<Value> {
    let Some(mut source) = input(node, "kernel_lime", None)? else {
        return Ok(Value::Null);
    };
    let table = "capture_nodes";
    if (source.started_at.is_none() || source.ended_at.is_none())
        && node.caps.has_table(table)
        && node.caps.has_col(table, "node_id")
    {
        let start = optional_column(node, table, "capture_started_utc");
        let end = optional_column(node, table, "capture_finished_utc");
        let window: Option<(Option<String>, Option<String>)> = node
            .db
            .query_row(
                &format!("SELECT {start},{end} FROM capture_nodes WHERE node_id=?1"),
                [&node.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((start, end)) = window {
            source.started_at = source.started_at.or(start);
            source.ended_at = source.ended_at.or(end);
        }
    }
    Ok(json!(source))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn not_current_requires_two_observed_response_addresses() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let sql = format!("SELECT {REQUEST_STATE} FROM (SELECT ?1 AS basis_json)");
        let basis = |protocol, current_response: Option<&str>| {
            json!({
                "request_state": "not_current",
                "protocol": protocol,
                "response_address": "0x10",
                "current_response": current_response,
            })
        };
        for (input, expected) in [
            (basis("HTTP/1.1", Some("0x20")), "not_current"),
            (basis("HTTP/1.1", None), "unknown"),
            (basis("HTTP/1.1", Some("0x10")), "unknown"),
            (basis("HTTP/2.0", Some("0x20")), "unknown"),
        ] {
            let observed: String = db
                .query_row(&sql, [input.to_string()], |row| row.get(0))
                .unwrap();
            assert_eq!(observed, expected);
        }
    }
}
