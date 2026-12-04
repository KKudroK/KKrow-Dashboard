use crate::{
    repository::{availability, id, timestamp, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage_v13::IndicatorCandidate;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
};

const KINDS: &[&str] = &["ip", "domain"];

pub fn reputation_feature(db: &Connection) -> rusqlite::Result<Value> {
    let (columns, required): (usize, usize) = db.query_row(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE name IN
         ('run_id','indicator_kind','indicator_value','stats_json','vt_analyzed_at','looked_up_at'))
         FROM pragma_table_info('ioc_reputation')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(availability(
        required == 6,
        if columns == 0 {
            "reputation_not_stored"
        } else {
            "reputation_schema_mismatch"
        },
    ))
}

struct Report {
    stats: Option<BTreeMap<String, u64>>,
    vt_analyzed_at: Option<String>,
    looked_up_at: Option<String>,
}

impl Report {
    fn flagged(&self) -> bool {
        self.stats.as_ref().is_some_and(|stats| {
            ["malicious", "suspicious"]
                .iter()
                .any(|k| stats.get(*k).is_some_and(|n| *n > 0))
        })
    }
}

fn canonical_value(kind: &str, value: &str) -> String {
    let value = value.trim();
    if kind == "domain" {
        return value.trim_end_matches('.').to_ascii_lowercase();
    }
    value
        .parse::<IpAddr>()
        .map(|ip| ip.to_canonical().to_string())
        .unwrap_or_else(|_| value.to_owned())
}

type IndicatorKey = (String, String);

fn report_time(value: &str) -> Option<String> {
    // SQLite can serialize an integral Unix second in a TEXT column as a REAL.
    timestamp(value.strip_suffix(".0").unwrap_or(value))
}

fn read_reports(
    db: &Connection,
    run: &str,
    kind: Option<&str>,
) -> anyhow::Result<BTreeMap<IndicatorKey, Report>> {
    let mut stmt = db.prepare(
        "SELECT indicator_kind, indicator_value, stats_json,
                CAST(vt_analyzed_at AS TEXT), CAST(looked_up_at AS TEXT)
         FROM ioc_reputation WHERE run_id = ?1 AND indicator_kind IN ('ip','domain')
         AND (?2 IS NULL OR indicator_kind = ?2)",
    )?;
    let mut rows = stmt.query(params![run, kind])?;
    let mut reports = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let value = canonical_value(&kind, &row.get::<_, String>(1)?);
        let stats: Option<String> = row.get(2)?;
        let report = Report {
            stats: stats.as_deref().map(serde_json::from_str).transpose()?,
            vt_analyzed_at: row
                .get::<_, Option<String>>(3)?
                .as_deref()
                .and_then(report_time),
            looked_up_at: row
                .get::<_, Option<String>>(4)?
                .as_deref()
                .and_then(report_time),
        };
        anyhow::ensure!(
            reports.insert((kind, value), report).is_none(),
            "Duplicate ioc_reputation entry for this run and indicator"
        );
    }
    Ok(reports)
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

pub fn indicators(c: &Catalog, f: &Filters, detail: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.status.as_deref(), &["completed", "not_stored"])?;
    Filters::require_values(f.view.as_deref(), &["list", "reports"])?;
    let db = c.reader.connection();
    let feature = reputation_feature(db)?;
    let reports = if feature["available"] == true {
        read_reports(db, &c.run_id, f.kind.as_deref())?
    } else {
        BTreeMap::new()
    };
    let mut groups = BTreeMap::<IndicatorKey, Vec<IndicatorCandidate>>::new();
    for row in rrudrok_ioc_candidates::read(&c.reader, f.kind.as_deref())? {
        let value = canonical_value(&row.indicator_kind, &row.indicator_value);
        groups
            .entry((row.indicator_kind.clone(), value))
            .or_default()
            .push(row);
    }
    let observed = groups.len();
    for key in reports.keys() {
        groups.entry(key.clone()).or_default();
    }

    let reports_only = f.view.as_deref() == Some("reports");
    let mut result = Vec::new();
    let mut available_statuses = BTreeSet::new();
    for (key, evidence) in groups {
        let report = reports.get(&key);
        let (kind, value) = key;
        let indicator_id = id("indicator", (&kind, &value));
        if let Some(wanted) = detail {
            // Older deep links used the spelling in the observation.
            if wanted != indicator_id
                && !evidence
                    .iter()
                    .any(|r| id("indicator", (&kind, &r.indicator_value)) == wanted)
            {
                continue;
            }
        } else if reports_only {
            if report.is_none() {
                continue;
            }
        } else if evidence.is_empty() || (kind == "ip" && !report.is_some_and(Report::flagged)) {
            continue;
        }
        let status = if report.is_some() {
            "completed"
        } else {
            "not_stored"
        };
        available_statuses.insert(status);
        if f.status.as_deref().is_some_and(|wanted| status != wanted) {
            continue;
        }

        let mut row = json!({
            "id": indicator_id, "kind": kind, "value": value, "status": status,
            "report_status": report.map(|_| "found"), "stats": report.and_then(|r| r.stats.as_ref()),
            "vt_analyzed_at": report.and_then(|r| r.vt_analyzed_at.as_deref()),
            "looked_up_at": report.and_then(|r| r.looked_up_at.as_deref()),
            "evidence_count": evidence.len(),
            "workload_count": evidence.iter().filter_map(|r| r.pod_uid.as_deref()).collect::<BTreeSet<_>>().len()
        });
        if detail.is_some() {
            row["evidence"] = json!(evidence.iter().take(200).map(|r| {
                let (kind, source_id, link) = candidate_source(r);
                json!({
                    "id": r.indicator_id, "kind": kind, "source_record_id": source_id,
                    "network_evidence_id": link, "node_id": r.node_id, "node_name": r.node_name, "pod_uid": r.pod_uid,
                    "host_pid": r.host_pid, "file_path": r.file_path
                })
            }).collect::<Vec<_>>());
            return Ok(row);
        }
        result.push(row);
    }
    if detail.is_some() {
        return Err(ApiError::Missing);
    }
    let mut page = f.page(result);
    if f.kind.is_none() && f.status.is_none() {
        page["summary"] = json!({
            "observed": observed, "reports": reports.len(),
            "flagged": reports.values().filter(|report| report.flagged()).count()
        });
    }
    page["available_statuses"] = json!(available_statuses);
    page["feature"] = feature;
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_database_and_incompatible_table_have_distinct_states() -> anyhow::Result<()> {
        let db = Connection::open_in_memory()?;
        assert_eq!(reputation_feature(&db)?["reason"], "reputation_not_stored");
        db.execute_batch("CREATE TABLE ioc_reputation(indicator_value TEXT)")?;
        assert_eq!(
            reputation_feature(&db)?["reason"],
            "reputation_schema_mismatch"
        );
        Ok(())
    }

    #[test]
    fn reads_saved_reports_for_the_selected_run_and_kind() -> anyhow::Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            r#"
            CREATE TABLE ioc_reputation (
                run_id TEXT, indicator_kind TEXT, indicator_value TEXT, stats_json TEXT,
                vt_analyzed_at TEXT, looked_up_at INTEGER
            );
            INSERT INTO ioc_reputation VALUES
                ('a','domain','Example.ORG.','{"suspicious":2}',NULL,1735689600),
                ('a','ip','2001:0db8::1','{"malicious":0}','1735689600.0',NULL),
                ('b','domain','example.org','{"malicious":10}',NULL,NULL);
            PRAGMA query_only=ON;
        "#,
        )?;
        assert_eq!(reputation_feature(&db)?["available"], true);
        let reports = read_reports(&db, "a", Some("domain"))?;
        assert_eq!(reports.len(), 1);
        let saved = &reports[&("domain".into(), "example.org".into())];
        assert!(saved.flagged());
        assert_eq!(saved.looked_up_at.as_deref(), Some("2025-01-01T00:00:00Z"));
        assert!(saved.vt_analyzed_at.is_none());
        let reports = read_reports(&db, "a", None)?;
        assert_eq!(reports.len(), 2);
        let clean = &reports[&("ip".into(), "2001:db8::1".into())];
        assert!(!clean.flagged());
        assert_eq!(
            clean.vt_analyzed_at.as_deref(),
            Some("2025-01-01T00:00:00Z")
        );
        Ok(())
    }
}
