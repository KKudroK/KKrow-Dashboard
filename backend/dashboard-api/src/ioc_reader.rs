use crate::{
    repository::{availability, id, timestamp, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage_v13::{IndicatorCandidate, PodView};
use rusqlite::{Connection, ToSql};
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
};

const KINDS: &[&str] = &["ip", "domain"];
const EVIDENCE_PAGE_SIZE: usize = 200;

enum ReputationSchema {
    Native,
    PerRun,
    Missing,
    Incompatible,
}

fn reputation_schema(db: &Connection) -> rusqlite::Result<ReputationSchema> {
    db.query_row(
        "SELECT COUNT(*),
                COUNT(*) FILTER (WHERE name IN ('indicator_kind','normalized_value','last_analysis_stats','last_analysis_date','fetched_at')),
                COUNT(*) FILTER (WHERE name IN ('run_id','indicator_kind','indicator_value','stats_json','vt_analyzed_at','looked_up_at'))
         FROM pragma_table_info('ioc_reputation')",
        [],
        |row| {
            let counts: (usize, usize, usize) = (row.get(0)?, row.get(1)?, row.get(2)?);
            Ok(match counts {
                (0, _, _) => ReputationSchema::Missing,
                (_, 5, _) => ReputationSchema::Native,
                (_, _, 6) => ReputationSchema::PerRun,
                _ => ReputationSchema::Incompatible,
            })
        },
    )
}

pub fn reputation_feature(db: &Connection) -> rusqlite::Result<Value> {
    Ok(match reputation_schema(db)? {
        ReputationSchema::Native | ReputationSchema::PerRun => availability(true, ""),
        ReputationSchema::Missing => availability(false, "reputation_not_stored"),
        ReputationSchema::Incompatible => availability(false, "reputation_schema_mismatch"),
    })
}

struct Report {
    stats: Option<BTreeMap<String, u64>>,
    vt_analyzed_at: Option<String>,
    looked_up_at: Option<String>,
}

impl Report {
    fn risk_counts(&self) -> (u64, u64) {
        let count = |label: &str| {
            self.stats
                .as_ref()
                .and_then(|stats| stats.get(label))
                .copied()
                .unwrap_or(0)
        };
        (count("malicious"), count("suspicious"))
    }

    fn flagged(&self) -> bool {
        self.risk_counts() != (0, 0)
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
    let (sql, bindings): (&str, &[&dyn ToSql]) = match reputation_schema(db)? {
        ReputationSchema::Native => (
            "SELECT indicator_kind, normalized_value, last_analysis_stats,
                    CAST(last_analysis_date AS TEXT), CAST(fetched_at AS TEXT)
             FROM ioc_reputation WHERE indicator_kind IN ('ip','domain')
             AND (?1 IS NULL OR indicator_kind = ?1)",
            &[&kind],
        ),
        ReputationSchema::PerRun => (
            "SELECT indicator_kind, indicator_value, stats_json,
                    CAST(vt_analyzed_at AS TEXT), CAST(looked_up_at AS TEXT)
             FROM ioc_reputation WHERE run_id = ?2 AND indicator_kind IN ('ip','domain')
             AND (?1 IS NULL OR indicator_kind = ?1)",
            &[&kind, &run],
        ),
        ReputationSchema::Missing | ReputationSchema::Incompatible => return Ok(BTreeMap::new()),
    };
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query(bindings)?;
    let mut reports = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let value = canonical_value(&kind, &row.get::<_, String>(1)?);
        let stats: Option<String> = row.get(2)?;
        let report = Report {
            stats: stats
                .as_deref()
                .and_then(|text| serde_json::from_str(text).ok()),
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

fn candidate_source(row: &IndicatorCandidate) -> (Option<&'static str>, Option<String>) {
    match row.source_table.as_str() {
        "sockets" => (
            Some("socket"),
            Some(id("socket", (Some(row.node_id.as_str()), &row.source_key))),
        ),
        "sessions" => (
            Some("session"),
            Some(id("session", (None::<&str>, &row.source_key))),
        ),
        "conntrack" => (
            Some("conntrack"),
            Some(id(
                "conntrack",
                (Some(row.node_id.as_str()), &row.source_key),
            )),
        ),
        "drift_files" => (Some("drift_file"), None),
        _ => (None, None),
    }
}

fn key(kind: &str, value: &str) -> String {
    id("indicator", (kind, value))
}

pub fn indicators(c: &Catalog, f: &Filters, detail: Option<&str>) -> ApiResult {
    Filters::require_values(f.kind.as_deref(), KINDS)?;
    Filters::require_values(f.status.as_deref(), &["completed", "not_started"])?;
    Filters::require_values(f.view.as_deref(), &["list"])?;
    let reports = read_reports(c.reader.connection(), &c.run_id, None)?;
    let candidates = rrudrok_ioc_candidates::read(&c.reader, None)?;
    let mut result = indicator_results(candidates, &reports, f, detail)?;
    if let Some(evidence) = result.get_mut("evidence").and_then(Value::as_array_mut) {
        let pods = c.pods()?;
        for record in evidence {
            record["pod_name"] = json!(observed_pod_name(
                pods,
                record["node_id"].as_str(),
                record["pod_uid"].as_str(),
            ));
        }
    }
    Ok(result)
}

fn observed_pod_name<'a>(
    pods: &'a [PodView],
    node: Option<&str>,
    uid: Option<&str>,
) -> Option<&'a str> {
    let (node, uid) = (node?, uid.filter(|uid| !uid.is_empty())?);
    pods.iter()
        .filter(|pod| pod.node_id == node && pod.pod_uid == uid)
        .find_map(|pod| {
            pod.pod_name
                .as_deref()
                .filter(|name| !name.trim().is_empty())
        })
}

fn indicator_results(
    candidates: Vec<IndicatorCandidate>,
    reports: &BTreeMap<IndicatorKey, Report>,
    f: &Filters,
    detail: Option<&str>,
) -> ApiResult {
    let mut groups = BTreeMap::<(String, String), Vec<IndicatorCandidate>>::new();
    for row in candidates {
        let value = canonical_value(&row.indicator_kind, &row.indicator_value);
        groups
            .entry((row.indicator_kind.clone(), value))
            .or_default()
            .push(row);
    }

    let limit = f.limit.unwrap_or(50);
    let offset = f.offset.unwrap_or(0);
    let mut matching = Vec::new();
    let observed = groups.len();
    let (mut stored, mut flagged) = (0, 0);
    for (indicator, evidence) in groups {
        let Some(report) = reports.get(&indicator) else {
            continue;
        };
        stored += 1;
        if !report.flagged() {
            continue;
        }
        flagged += 1;
        let (kind, value) = &indicator;
        // Older links can contain the hash of the original observation value.
        if detail.is_some_and(|wanted| {
            wanted != key(kind, value)
                && !evidence
                    .iter()
                    .any(|row| wanted == key(kind, &row.indicator_value))
        }) {
            continue;
        }
        if f.kind.as_deref().is_some_and(|wanted| wanted != kind)
            || f.status.as_deref() == Some("not_started")
        {
            continue;
        }
        matching.push((indicator, evidence, report));
        if detail.is_some() {
            break;
        }
    }
    if detail.is_none() {
        // Sort before pagination and preserve the kind/value order for exact ties.
        matching.sort_by_cached_key(|(_, _, report)| Reverse(report.risk_counts()));
    }
    let total = matching.len();
    let mut items = Vec::new();
    let (start, size) = if detail.is_some() {
        (0, 1)
    } else {
        (offset, limit)
    };
    for ((kind, value), evidence, report) in matching.into_iter().skip(start).take(size) {
        let workload_count = evidence
            .iter()
            .filter_map(|r| r.pod_uid.as_deref())
            .filter(|uid| !uid.is_empty())
            .collect::<BTreeSet<_>>()
            .len();
        let mut row = json!({
            "id": key(&kind, &value), "kind": kind, "value": value, "status": "completed",
            "stats": report.stats, "vt_analyzed_at": report.vt_analyzed_at,
            "looked_up_at": report.looked_up_at,
            "evidence_count": evidence.len(), "workload_count": workload_count
        });
        if detail.is_some() {
            row["evidence"] = json!(evidence
                .iter()
                .skip(offset)
                .take(
                    f.limit
                        .unwrap_or(EVIDENCE_PAGE_SIZE)
                        .min(EVIDENCE_PAGE_SIZE)
                )
                .map(|r| {
                    let (kind, link) = candidate_source(r);
                    json!({
                        "id": r.indicator_id, "kind": kind, "source_table": r.source_table,
                        "source_record_id": r.source_key, "network_evidence_id": link,
                        "node_id": r.node_id, "node_name": r.node_name, "pod_uid": r.pod_uid,
                        "process_key": r.process_key,
                        "host_pid": r.host_pid, "file_path": r.file_path
                    })
                })
                .collect::<Vec<_>>());
            return Ok(row);
        }
        items.push(row);
    }
    if detail.is_some() {
        return Err(ApiError::Missing);
    }
    Ok(json!({
        "items": items, "total": total, "limit": limit, "offset": offset,
        "summary": {"indicators": observed, "stored_reports": stored, "flagged": flagged}
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pod_name_requires_matching_node_and_uid() {
        let pods: Vec<PodView> = [("node-a", ""), ("node-a", "frontend"), ("node-b", "worker")]
            .into_iter()
            .map(|(node, name)| {
                serde_json::from_value(json!({
                    "node_id": node, "pod_uid": "pod-1", "pod_name": name,
                    "state": "running", "confidence": "confirmed",
                    "live_proc_count": 1, "dead_proc_count": 0, "target_count": 0,
                    "open_socket_count": 0, "secret_count": 0, "drift_count": 0,
                    "activity_count": 0, "containers": [], "sources": [], "basis": {}
                }))
                .unwrap()
            })
            .collect();
        assert_eq!(
            observed_pod_name(&pods, Some("node-a"), Some("pod-1")),
            Some("frontend")
        );
        assert_eq!(
            observed_pod_name(&pods, Some("node-b"), Some("pod-1")),
            Some("worker")
        );
        assert_eq!(
            observed_pod_name(&pods, Some("node-a"), Some("pod-2")),
            None
        );
        assert_eq!(
            observed_pod_name(&pods, Some("node-c"), Some("pod-1")),
            None
        );
        assert_eq!(observed_pod_name(&pods, Some("node-a"), None), None);
        assert_eq!(observed_pod_name(&pods, Some("node-a"), Some("")), None);
    }

    fn candidate(id: i64, kind: &str, value: &str) -> IndicatorCandidate {
        IndicatorCandidate {
            indicator_id: id,
            indicator_kind: kind.into(),
            indicator_value: value.into(),
            node_id: "sample-node".into(),
            node_name: None,
            pod_uid: Some("sample-pod".into()),
            process_key: None,
            host_pid: None,
            source_table: "sessions".into(),
            source_key: id.to_string(),
            file_path: None,
            recovered_bytes: None,
            size_bytes: None,
            hash_coverage: None,
        }
    }

    fn report(label: &str, count: u64) -> Report {
        Report {
            stats: Some(BTreeMap::from([(label.into(), count)])),
            vt_analyzed_at: None,
            looked_up_at: None,
        }
    }

    #[test]
    fn lists_only_observed_detections_and_restricts_detail_to_the_same_set() {
        let candidates = vec![
            candidate(1, "domain", "Api.example.org."),
            candidate(2, "domain", "api.example.org"),
            candidate(3, "domain", "www.example.org"),
            candidate(4, "ip", "192.0.2.1"),
            candidate(5, "ip", "192.0.2.2"),
        ];
        let reports = BTreeMap::from([
            (
                ("domain".into(), "api.example.org".into()),
                report("suspicious", 1),
            ),
            (("ip".into(), "192.0.2.1".into()), report("malicious", 2)),
            (("ip".into(), "192.0.2.2".into()), report("malicious", 0)),
            (("ip".into(), "192.0.2.99".into()), report("malicious", 3)),
        ]);
        let filters = Filters {
            kind: Some("domain".into()),
            limit: Some(1),
            ..Default::default()
        };
        let page = indicator_results(candidates.clone(), &reports, &filters, None).unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        assert_eq!(page["items"][0]["value"], "api.example.org");
        assert_eq!(page["items"][0]["evidence_count"], 2);
        assert_eq!(
            page["summary"],
            json!({"indicators": 4, "stored_reports": 3, "flagged": 2})
        );

        let past_end = Filters {
            offset: Some(1),
            ..filters
        };
        let page = indicator_results(candidates.clone(), &reports, &past_end, None).unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"], json!([]));

        for (kind, value) in [
            ("domain", "www.example.org"),
            ("ip", "192.0.2.2"),
            ("ip", "192.0.2.99"),
        ] {
            let answer = indicator_results(
                candidates.clone(),
                &reports,
                &Filters::default(),
                Some(&key(kind, value)),
            );
            assert!(matches!(answer, Err(ApiError::Missing)));
        }
        let original_id = key("domain", "Api.example.org.");
        let detail = indicator_results(
            candidates,
            &reports,
            &Filters::default(),
            Some(&original_id),
        )
        .unwrap();
        assert_eq!(detail["id"], key("domain", "api.example.org"));
        assert_eq!(detail["value"], "api.example.org");
        assert_eq!(detail["evidence_count"], 2);
        assert_eq!(detail["workload_count"], 1);
    }

    #[test]
    fn sorts_all_detections_by_risk_before_pagination() {
        let candidates = vec![
            candidate(1, "domain", "a-suspicious.example"),
            candidate(2, "domain", "b-malicious.example"),
            candidate(3, "domain", "c-malicious.example"),
            candidate(4, "domain", "d-malicious.example"),
            candidate(5, "domain", "z-malicious.example"),
        ];
        let mut mixed = report("malicious", 2);
        mixed.stats.as_mut().unwrap().insert("suspicious".into(), 1);
        let reports = BTreeMap::from([
            (
                ("domain".into(), "a-suspicious.example".into()),
                report("suspicious", 20),
            ),
            (
                ("domain".into(), "b-malicious.example".into()),
                report("malicious", 2),
            ),
            (("domain".into(), "c-malicious.example".into()), mixed),
            (
                ("domain".into(), "d-malicious.example".into()),
                report("malicious", 2),
            ),
            (
                ("domain".into(), "z-malicious.example".into()),
                report("malicious", 3),
            ),
        ]);
        for (offset, expected) in [
            (0, vec!["z-malicious.example", "c-malicious.example"]),
            (2, vec!["b-malicious.example", "d-malicious.example"]),
            (4, vec!["a-suspicious.example"]),
        ] {
            let filters = Filters {
                limit: Some(2),
                offset: Some(offset),
                ..Default::default()
            };
            let page = indicator_results(candidates.clone(), &reports, &filters, None).unwrap();
            let values: Vec<_> = page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["value"].as_str().unwrap())
                .collect();
            assert_eq!(page["total"], 5);
            assert_eq!(values, expected);
        }
    }

    #[test]
    fn detail_returns_every_source_in_nonoverlapping_batches() {
        let id = key("ip", "192.0.2.1");
        let reports = BTreeMap::from([(("ip".into(), "192.0.2.1".into()), report("malicious", 1))]);
        for count in [200, 201, 1077] {
            let candidates: Vec<_> = (1..=count)
                .map(|n| candidate(n, "ip", "192.0.2.1"))
                .collect();
            let mut ids = Vec::new();
            for offset in (0..=count as usize).step_by(EVIDENCE_PAGE_SIZE) {
                let filters = Filters {
                    offset: Some(offset),
                    ..Default::default()
                };
                let row =
                    indicator_results(candidates.clone(), &reports, &filters, Some(&id)).unwrap();
                assert_eq!(row["evidence_count"], count);
                let batch = row["evidence"].as_array().unwrap();
                assert_eq!(
                    batch.len(),
                    (count as usize - offset).min(EVIDENCE_PAGE_SIZE)
                );
                ids.extend(batch.iter().map(|source| source["id"].as_i64().unwrap()));
            }
            assert_eq!(ids, (1..=count).collect::<Vec<_>>());
        }
    }

    #[test]
    fn legacy_database_and_incompatible_table_have_distinct_states() -> anyhow::Result<()> {
        let db = Connection::open_in_memory()?;
        assert_eq!(reputation_feature(&db)?["reason"], "reputation_not_stored");
        assert!(read_reports(&db, "a", None)?.is_empty());
        db.execute_batch("CREATE TABLE ioc_reputation(indicator_value TEXT)")?;
        assert!(read_reports(&db, "a", None)?.is_empty());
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

    #[test]
    fn reads_native_reports_by_normalized_indicator() -> anyhow::Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            r#"
            CREATE TABLE ioc_reputation (
                indicator_kind TEXT, normalized_value TEXT, last_analysis_stats TEXT,
                last_analysis_date INTEGER, fetched_at INTEGER,
                PRIMARY KEY (indicator_kind, normalized_value)
            );
            INSERT INTO ioc_reputation VALUES
                ('domain','example.org','{"suspicious":2}',NULL,1735689600),
                ('ip','2001:db8::1','{"malicious":0}',1735689600,1735689601);
            PRAGMA query_only=ON;
        "#,
        )?;
        assert_eq!(reputation_feature(&db)?["available"], true);
        let reports = read_reports(&db, "active-run", Some("domain"))?;
        assert_eq!(reports.len(), 1);
        let saved = &reports[&("domain".into(), "example.org".into())];
        assert!(saved.flagged());
        assert_eq!(saved.looked_up_at.as_deref(), Some("2025-01-01T00:00:00Z"));
        assert!(saved.vt_analyzed_at.is_none());
        let all = read_reports(&db, "active-run", None)?;
        assert_eq!(all.len(), 2);
        let ip = &all[&("ip".into(), "2001:db8::1".into())];
        assert!(!ip.flagged());
        assert_eq!(ip.vt_analyzed_at.as_deref(), Some("2025-01-01T00:00:00Z"));
        Ok(())
    }
}
