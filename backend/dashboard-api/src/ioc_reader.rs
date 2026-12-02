use crate::{
    network::evidence_id,
    repository::{availability, id, timestamp, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage::IndicatorCandidate;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    time::Duration,
};

const KINDS: &[&str] = &["ip", "domain", "sha256", "url"];
const STATUSES: &[&str] = &[
    "not_started",
    "pending",
    "running",
    "completed",
    "retry_wait",
    "rate_limited",
    "configuration_error",
    "failed",
    "local_only",
    "excluded",
];

fn worker(c: &Catalog) -> anyhow::Result<Option<Connection>> {
    let Some(path) = &c.config.ioc_db else {
        return Ok(None);
    };
    if !path.try_exists()? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(500))?;
    Ok(Some(db))
}

pub fn worker_available(c: &Catalog) -> anyhow::Result<bool> {
    let Some(db) = worker(c)? else {
        return Ok(false);
    };
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='case_indicators' AND type='view')",
        [],
        |r| r.get(0),
    )?)
}

fn candidate_rows(c: &Catalog, kind: Option<&str>) -> anyhow::Result<Vec<IndicatorCandidate>> {
    let mut rows = rrudrok_ioc_candidates::read(&c.reader, kind)?;
    rows.retain(|row| {
        row.indicator_kind != "sha256" || rrudrok_ioc_candidates::is_complete_file_hash(row)
    });
    Ok(rows)
}

fn key(kind: &str, value: &str) -> String {
    id("indicator", (kind, value))
}

fn candidate_source(row: &IndicatorCandidate) -> (Option<&'static str>, Value, Option<String>) {
    match row.source_table.as_str() {
        "sockets" => (
            Some("socket"),
            json!(row.source_key),
            Some(evidence_id("socket", Some(row.node_id.as_str()), &row.source_key)),
        ),
        "sessions" => (
            Some("session"),
            json!(row.source_key),
            Some(evidence_id("session", None, &row.source_key)),
        ),
        "conntrack" => (
            Some("conntrack"),
            json!(row.source_key),
            Some(evidence_id("conntrack", Some(row.node_id.as_str()), &row.source_key)),
        ),
        "drift_files" => (Some("drift_file"), json!(row.source_key), None),
        _ => (None, json!(row.source_key), None),
    }
}

pub fn indicators_for_evidence(c: &Catalog, id: &str) -> anyhow::Result<Vec<String>> {
    if !id.starts_with("socket_") && !id.starts_with("session_") && !id.starts_with("conntrack_") {
        return Ok(vec![]);
    }
    let worker_db = worker(c)?;
    let cache = cached(c, worker_db.as_ref())?;
    let ids: BTreeSet<_> = candidate_rows(c, None)?
        .iter()
        .filter(|r| {
            candidate_source(r).2.as_deref() == Some(id)
                && visible_in_overview(&r.indicator_kind, &r.indicator_value, &cache)
        })
        .map(|r| key(&r.indicator_kind, &r.indicator_value))
        .collect();
    Ok(ids.into_iter().take(100).collect())
}

fn cached(c: &Catalog, db: Option<&Connection>) -> anyhow::Result<HashMap<String, Value>> {
    let Some(db) = db else {
        return Ok(HashMap::new());
    };
    let mut statement = db.prepare(
        "SELECT kind,value,lookup_status,report_status,stats_json,vt_analyzed_at,looked_up_at
         FROM case_indicators WHERE case_id=?1 AND run_id=?2",
    )?;
    let mut rows = statement.query([c.config.case_id(), &c.run_id])?;
    let mut cache = HashMap::new();
    while let Some(r) = rows.next()? {
        let kind: String = r.get(0)?;
        let value: String = r.get(1)?;
        let lookup: String = r.get(2)?;
        let report: Option<String> = r.get(3)?;
        let stats: Option<String> = r.get(4)?;
        let stats: Option<Value> = if report.as_deref() == Some("found") {
            stats.as_deref().map(serde_json::from_str).transpose()?
        } else {
            None
        };
        let updated = |column| -> rusqlite::Result<Option<String>> {
            Ok(r.get::<_, Option<String>>(column)?
                .as_deref()
                .and_then(timestamp))
        };
        cache.insert(
            key(&kind, &value),
            json!({
                "lookup_status": lookup, "report_status": report, "stats": stats,
                "vt_analyzed_at": updated(5)?, "looked_up_at": updated(6)?
            }),
        );
    }
    Ok(cache)
}

fn visible_in_overview(kind: &str, value: &str, cache: &HashMap<String, Value>) -> bool {
    if kind != "ip" {
        return true;
    }
    let Some(report) = cache.get(&key(kind, value)) else {
        return false;
    };
    report["report_status"] == "found"
        && (report["stats"]["malicious"].as_u64().unwrap_or(0) > 0
            || report["stats"]["suspicious"].as_u64().unwrap_or(0) > 0)
}

fn activity(c: &Catalog, f: &Filters, db: Option<&Connection>) -> ApiResult {
    let Some(db) = db else {
        let mut page = f.page(vec![]);
        page["feature"] = availability(false, "worker_results_unavailable");
        return Ok(page);
    };
    let mut stmt = db.prepare(
        "SELECT job_id,kind,value,lookup_status,attempted_at,next_attempt_at
           FROM case_lookup_activity WHERE case_id=?1 AND run_id=?2
          ORDER BY attempted_at DESC, job_id",
    )?;
    let mut rows = stmt.query([c.config.case_id(), &c.run_id])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let kind: String = r.get(1)?;
        let status: String = r.get(3)?;
        if f.kind.as_ref().is_some_and(|v| v != &kind)
            || f.status.as_ref().is_some_and(|v| v != &status)
        {
            continue;
        }
        let value: String = r.get(2)?;
        out.push(json!({
            "job_id": r.get::<_, String>(0)?, "indicator_id": key(&kind, &value),
            "kind": kind, "value": value, "lookup_status": status, "status": status,
            "attempted_at": r.get::<_, Option<String>>(4)?.as_deref().and_then(timestamp),
            "next_attempt_at": r.get::<_, Option<String>>(5)?.as_deref().and_then(timestamp)
        }));
    }
    let mut page = f.page(out);
    page["feature"] = availability(true, "");
    Ok(page)
}

fn lookup_totals(
    c: &Catalog,
    db: &Connection,
    cache: &HashMap<String, Value>,
) -> anyhow::Result<Value> {
    let mut stmt = db.prepare(
        "SELECT kind,value,lookup_status FROM case_lookup_activity WHERE case_id=?1 AND run_id=?2",
    )?;
    let mut rows = stmt.query([c.config.case_id(), &c.run_id])?;
    let (mut targets, mut completed, mut found, mut no_report, mut waiting) = (0, 0, 0, 0, 0);
    while let Some(row) = rows.next()? {
        targets += 1;
        let status: String = row.get(2)?;
        if status == "completed" {
            completed += 1;
            let kind: String = row.get(0)?;
            let value: String = row.get(1)?;
            match cache
                .get(&key(&kind, &value))
                .and_then(|r| r["report_status"].as_str())
            {
                Some("found") => found += 1,
                Some("no_report") => no_report += 1,
                _ => {}
            }
        } else if matches!(
            status.as_str(),
            "pending" | "running" | "retry_wait" | "rate_limited"
        ) {
            waiting += 1;
        }
    }
    Ok(json!({
        "targets": targets, "completed": completed, "found": found,
        "no_report": no_report, "waiting": waiting
    }))
}

pub fn indicators(c: &Catalog, f: &Filters, detail: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.status.as_deref(), STATUSES)?;
    Filters::require_values(f.view.as_deref(), &["list", "activity"])?;
    let worker = worker(c)?;
    if detail.is_none() && f.view.as_deref() == Some("activity") {
        return activity(c, f, worker.as_ref());
    }
    let cache = cached(c, worker.as_ref())?;
    let mut groups = BTreeMap::<(String, String), Vec<IndicatorCandidate>>::new();
    for row in candidate_rows(c, f.kind.as_deref())? {
        if detail.is_some_and(|wanted| wanted != key(&row.indicator_kind, &row.indicator_value)) {
            continue;
        }
        groups
            .entry((row.indicator_kind.clone(), row.indicator_value.clone()))
            .or_default()
            .push(row);
    }
    let mut result = Vec::new();
    let mut available_statuses = BTreeSet::new();
    for ((kind, value), evidence) in groups {
        if detail.is_none() && !visible_in_overview(&kind, &value, &cache) {
            continue;
        }
        let key = key(&kind, &value);
        let mut row = cache.get(&key).cloned().unwrap_or_else(|| {
            json!({
                "lookup_status": if worker.is_some() && kind == "url" { "local_only" } else { "not_started" },
                "report_status": null, "stats": null, "vt_analyzed_at": null, "looked_up_at": null
            })
        });
        if detail.is_none() {
            if let Some(status) = row["lookup_status"].as_str() {
                available_statuses.insert(status.to_owned());
            }
        }
        if f.status
            .as_deref()
            .is_some_and(|status| row["lookup_status"] != status)
        {
            continue;
        }
        row["id"] = json!(key);
        row["kind"] = json!(kind);
        row["value"] = json!(value);
        row["evidence_count"] = json!(evidence.len());
        row["workload_count"] = json!(evidence
            .iter()
            .filter_map(|r| r.pod_uid.as_deref())
            .collect::<BTreeSet<_>>()
            .len());
        row["status"] = row["lookup_status"].clone();
        if detail.is_some() {
            let pod_names: HashMap<&str, &str> = c
                .pods()
                .map(|pods| {
                    pods.iter()
                        .filter_map(|p| {
                            let name = p.pod_name.as_deref().filter(|s| !s.is_empty())?;
                            Some((p.pod_uid.as_str(), name))
                        })
                        .collect()
                })
                .unwrap_or_default();
            row["evidence"] = json!(evidence
                .iter()
                .take(200)
                .map(|r| {
                    let (kind, source_id, link) = candidate_source(r);
                    let pod_name = r
                        .pod_uid
                        .as_deref()
                        .and_then(|uid| pod_names.get(uid).copied());
                    json!({
                        "id": r.indicator_id, "kind": kind, "source_record_id": source_id,
                        "network_evidence_id": link,
                        "node_name": r.node_name.as_deref().unwrap_or(&r.node_id),
                        "pod_uid": r.pod_uid,
                        "pod_name": pod_name,
                        "host_pid": r.host_pid, "file_path": r.file_path, "hash_coverage": r.hash_coverage,
                        "recovered_bytes": r.recovered_bytes, "size_bytes": r.size_bytes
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
    // Present highest-severity & externally looked-up indicators first (malicious -> suspicious -> completed -> other).
    result.sort_by(|a, b| {
        let rank = |r: &Value| -> (u8, std::cmp::Reverse<u64>, std::cmp::Reverse<u64>) {
            let mal = r["stats"]["malicious"].as_u64().unwrap_or(0);
            let sus = r["stats"]["suspicious"].as_u64().unwrap_or(0);
            let tier = if mal > 0 {
                0
            } else if sus > 0 {
                1
            } else if r["lookup_status"] == "completed" {
                2
            } else if r["lookup_status"] == "local_only" {
                3
            } else if r["lookup_status"] == "excluded" {
                5
            } else {
                4
            };
            (tier, std::cmp::Reverse(mal), std::cmp::Reverse(sus))
        };
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a["kind"].as_str().cmp(&b["kind"].as_str()))
            .then_with(|| a["value"].as_str().cmp(&b["value"].as_str()))
    });
    let summary = if f.kind.is_none() && f.status.is_none() {
        let jobs = worker
            .as_ref()
            .map(|db| lookup_totals(c, db, &cache))
            .transpose()?;
        let malicious = worker.as_ref().map(|_| {
            result
                .iter()
                .filter(|r| r["stats"]["malicious"].as_u64().unwrap_or_default() > 0)
                .count()
        });
        Some(json!({"indicators": result.len(), "jobs": jobs, "malicious": malicious}))
    } else {
        None
    };
    let mut page = f.page(result);
    page["available_statuses"] = json!(available_statuses);
    if let Some(summary) = summary {
        page["summary"] = summary;
    }
    page["feature"] = availability(true, "");
    Ok(page)
}
