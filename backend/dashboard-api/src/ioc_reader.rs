use crate::{
    repository::{id, timestamp, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage_v13::IndicatorCandidate;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
};

const KINDS: &[&str] = &["ip", "domain"];
const STATUSES: &[&str] = &["completed", "not_started"];

fn normalized(kind: &str, value: &str) -> String {
    let value = value.trim();
    if kind == "domain" {
        return value.trim_end_matches('.').to_ascii_lowercase();
    }
    value.parse::<IpAddr>().map_or_else(
        |_| value.to_owned(),
        |ip| match ip {
            IpAddr::V4(ip) => ip.to_string(),
            IpAddr::V6(ip) => ip
                .to_ipv4_mapped()
                .map_or_else(|| ip.to_string(), |v4| v4.to_string()),
        },
    )
}

pub fn reputation_available(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='ioc_reputation' AND type='table')",
        [],
        |row| row.get(0),
    )
}

fn key(kind: &str, value: &str) -> String {
    id("indicator", (kind, value))
}

fn candidate_source(row: &IndicatorCandidate) -> (Option<&'static str>, Value, Option<String>) {
    match row.source_table.as_str() {
        "sockets" => (
            Some("socket"),
            json!(row.source_key),
            Some(id("socket", (Some(row.node_id.as_str()), &row.source_key))),
        ),
        "sessions" => (
            Some("session"),
            json!(row.source_key),
            Some(id("session", (None::<&str>, &row.source_key))),
        ),
        "conntrack" => (
            Some("conntrack"),
            json!(row.source_key),
            Some(id(
                "conntrack",
                (Some(row.node_id.as_str()), &row.source_key),
            )),
        ),
        "drift_files" => (Some("drift_file"), json!(row.source_key), None),
        _ => (None, json!(row.source_key), None),
    }
}

fn stored_reputation(db: &Connection) -> rusqlite::Result<BTreeMap<(String, String), Value>> {
    if !reputation_available(db)? {
        return Ok(BTreeMap::new());
    }
    let mut stmt = db.prepare(
        "SELECT indicator_kind, normalized_value, last_analysis_stats,
                last_analysis_date, fetched_at
         FROM ioc_reputation WHERE indicator_kind IN ('ip', 'domain')",
    )?;
    let rows = stmt.query_map([], |row| {
        let kind: String = row.get(0)?;
        let value: String = row.get(1)?;
        let stats = serde_json::from_str::<BTreeMap<String, u64>>(&row.get::<_, String>(2)?).ok();
        let utc = |column| -> rusqlite::Result<Option<String>> {
            Ok(row
                .get::<_, Option<i64>>(column)?
                .and_then(|seconds| timestamp(&seconds.to_string())))
        };
        Ok((
            (kind, value),
            json!({
                "status": "completed", "stats": stats,
                "vt_analyzed_at": utc(3)?, "looked_up_at": utc(4)?
            }),
        ))
    })?;
    rows.collect()
}

pub fn indicators(c: &Catalog, f: &Filters, detail: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.status.as_deref(), STATUSES)?;
    Filters::require_values(f.view.as_deref(), &["list"])?;
    let reports = stored_reputation(c.reader.connection())?;
    let mut groups = BTreeMap::<(String, String), Vec<IndicatorCandidate>>::new();
    for row in rrudrok_ioc_candidates::read(&c.reader, None)? {
        let value = normalized(&row.indicator_kind, &row.indicator_value);
        groups
            .entry((row.indicator_kind.clone(), value))
            .or_default()
            .push(row);
    }

    let mut result = Vec::new();
    let (mut observed, mut stored, mut flagged) = (0, 0, 0);
    for ((kind, value), evidence) in groups {
        let key_id = key(&kind, &value);
        // Older links can contain the hash of the original observation value.
        if detail.is_some_and(|wanted| {
            wanted != key_id
                && !evidence
                    .iter()
                    .any(|row| wanted == key(&kind, &row.indicator_value))
        }) {
            continue;
        }
        let report = reports.get(&(kind.clone(), value.clone()));
        observed += 1;
        stored += usize::from(report.is_some());
        flagged += usize::from(report.is_some_and(|r| {
            ["malicious", "suspicious"]
                .iter()
                .any(|label| r["stats"][label].as_u64().unwrap_or(0) > 0)
        }));
        let status = if report.is_some() {
            "completed"
        } else {
            "not_started"
        };
        if f.kind.as_deref().is_some_and(|wanted| wanted != kind)
            || f.status.as_deref().is_some_and(|wanted| wanted != status)
        {
            continue;
        }
        let mut row = report.cloned().unwrap_or_else(|| {
            json!({
                "status": status, "stats": null, "vt_analyzed_at": null, "looked_up_at": null
            })
        });
        row["id"] = json!(key_id);
        row["kind"] = json!(kind);
        row["value"] = json!(value);
        row["evidence_count"] = json!(evidence.len());
        row["workload_count"] = json!(evidence
            .iter()
            .filter_map(|r| r.pod_uid.as_deref())
            .filter(|uid| !uid.is_empty())
            .collect::<BTreeSet<_>>()
            .len());
        if detail.is_some() {
            row["evidence"] = json!(evidence
                .iter()
                .take(200)
                .map(|r| {
                    let (kind, source_id, link) = candidate_source(r);
                    json!({
                        "id": r.indicator_id, "kind": kind, "source_table": r.source_table,
                        "source_record_id": source_id, "network_evidence_id": link,
                        "node_id": r.node_id, "node_name": r.node_name, "pod_uid": r.pod_uid,
                        "host_pid": r.host_pid, "file_path": r.file_path
                    })
                })
                .collect::<Vec<_>>());
            return Ok(row);
        }
        result.push(row);
    }
    if detail.is_some() {
        return Err(ApiError::Missing);
    }
    let mut page = f.page(result);
    page["summary"] = json!({"indicators": observed, "stored_reports": stored, "flagged": flagged});
    Ok(page)
}
