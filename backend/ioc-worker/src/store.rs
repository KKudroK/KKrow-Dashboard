use crate::{
    next_utc_day, now, policy,
    virustotal::{Outcome, Reply},
};
use anyhow::{ensure, Context, Result};
use rrudrok_storage::IndicatorCandidate;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{path::Path, time::Duration};

const IOC_DB: i64 = 0x4b4b494f;
const RATE_DB: i64 = 0x4b4b5254;

fn open(path: &Path, kind: i64, schema: &str) -> Result<Connection> {
    let mut db = Connection::open(path).context("Could not open the worker database")?;
    db.busy_timeout(Duration::from_secs(5))?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id: i64 = tx.pragma_query_value(None, "application_id", |r| r.get(0))?;
    if id == 0 {
        let empty: bool = tx.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%')",
            [],
            |r| r.get(0),
        )?;
        ensure!(
            empty,
            "The worker requires a new database or a database it created"
        );
        tx.pragma_update(None, "application_id", kind)?;
        tx.execute_batch(schema)?;
    } else {
        ensure!(id == kind, "Wrong type of database for this worker");
    }
    tx.commit()?;
    db.pragma_update(None, "foreign_keys", true)?;
    Ok(db)
}

pub struct Store {
    db: Connection,
    case: String,
    run: String,
}

pub struct Job {
    pub id: i64,
    indicator: i64,
    pub kind: String,
    pub value: String,
    tries: i64,
}

impl Store {
    pub fn case_label(&self) -> &str {
        &self.case
    }

    pub fn open(path: &Path, case: &str, run: &str) -> Result<Self> {
        Ok(Self {
            db: open(path, IOC_DB, include_str!("schema.sql"))?,
            case: case.into(),
            run: run.into(),
        })
    }

    pub fn seed(
        &mut self,
        rows: &[IndicatorCandidate],
        scope: &policy::LookupScope<'_>,
    ) -> Result<usize> {
        let tx = self.db.transaction()?;
        tx.execute(
            "DELETE FROM evidence_links WHERE case_id=?1 AND run_id=?2",
            params![self.case, self.run],
        )?;
        {
            let mut indicator =
                tx.prepare("INSERT OR IGNORE INTO indicators(kind,value) VALUES (?1,?2)")?;
            let mut evidence = tx.prepare(
                "INSERT OR IGNORE INTO evidence_links(case_id,run_id,kind,original_value,evidence_id,indicator_id,
                    socket_id,session_id,drift_id,exclusion)
                 VALUES (?1,?2,?3,?4,?5,(SELECT id FROM indicators WHERE kind=?3 AND value=?6),?7,?8,?9,?10)"
            )?;
            for row in rows {
                if !matches!(row.indicator_kind.as_str(), "ip" | "domain") {
                    continue;
                }
                let c = policy::classify(row, scope);
                indicator.execute(params![c.kind, c.value])?;
                evidence.execute(params![
                    self.case,
                    self.run,
                    c.kind,
                    row.indicator_value,
                    row.indicator_evidence_id,
                    c.value,
                    row.socket_id,
                    row.session_id,
                    row.drift_id,
                    c.exclusion
                ])?;
            }
        }
        let eligible = tx.query_row(
            "SELECT COUNT(DISTINCT indicator_id) FROM evidence_links WHERE case_id=?1 AND run_id=?2 AND exclusion IS NULL",
            params![self.case,self.run], |r| r.get(0),
        )?;
        tx.execute(
            "UPDATE lookup_jobs SET state='pending', tries=0, due=?3
                     WHERE case_id=?1 AND run_id=?2 AND state='configuration_error'",
            params![self.case, self.run, now()],
        )?;
        tx.commit()?;
        self.reconcile()?;
        Ok(eligible)
    }

    pub fn reconcile(&mut self) -> Result<()> {
        let now = now();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE lookup_jobs SET state='retry_wait', due=?3, lease_until=NULL
             WHERE case_id=?1 AND run_id=?2 AND state='running' AND lease_until<=?3",
            params![self.case, self.run, now],
        )?;
        tx.execute(
            "UPDATE lookup_jobs SET state='completed', tries=0, lease_until=NULL
              WHERE case_id=?1 AND run_id=?2 AND state!='running' AND state!='completed'
                AND EXISTS (SELECT 1 FROM reputation_cache r WHERE r.indicator_id=lookup_jobs.indicator_id AND r.expires>?3)",
            params![self.case,self.run,now],
        )?;
        tx.execute(
            "INSERT INTO lookup_jobs(case_id,run_id,indicator_id,state,due)
             SELECT DISTINCT l.case_id,l.run_id,l.indicator_id,'pending',?3 FROM evidence_links l
              WHERE l.case_id=?1 AND l.run_id=?2 AND l.exclusion IS NULL
                AND NOT EXISTS (SELECT 1 FROM reputation_cache r WHERE r.indicator_id=l.indicator_id AND r.expires>?3)
             ON CONFLICT(case_id,run_id,indicator_id) DO UPDATE SET state='pending',tries=0,due=excluded.due
                WHERE lookup_jobs.state='completed'",
            params![self.case,self.run,now],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn next(&self) -> Result<Option<(Job, i64)>> {
        Ok(self.db.query_row(
            "SELECT j.id,j.indicator_id,i.kind,i.value,j.tries,j.due
               FROM lookup_jobs j JOIN indicators i ON i.id=j.indicator_id
              WHERE j.case_id=?1 AND j.run_id=?2 AND j.state IN ('pending','retry_wait','rate_limited')
                AND EXISTS (SELECT 1 FROM evidence_links l WHERE l.case_id=j.case_id AND l.run_id=j.run_id
                    AND l.indicator_id=j.indicator_id AND l.exclusion IS NULL)
              ORDER BY j.due, j.id LIMIT 1",
            params![self.case,self.run],
            |r| Ok((Job { id:r.get(0)?,indicator:r.get(1)?,kind:r.get(2)?,value:r.get(3)?,tries:r.get(4)? },r.get(5)?)),
        ).optional()?)
    }

    pub fn claim(&self, job: &Job, at: i64) -> Result<bool> {
        Ok(self.db.execute(
            "UPDATE lookup_jobs SET state='running',attempted=?2,lease_until=?2+90
             WHERE id=?1 AND state IN ('pending','retry_wait','rate_limited') AND due<=?2
                AND NOT EXISTS (SELECT 1 FROM lookup_jobs other WHERE other.indicator_id=lookup_jobs.indicator_id
                                AND other.state='running' AND other.lease_until>?2)",
            params![job.id,at],
        )? == 1)
    }

    pub fn defer_for_budget(&self, job: &Job, at: i64, until: i64) -> Result<()> {
        ensure!(self.db.execute(
            "UPDATE lookup_jobs SET state='rate_limited',due=?3,attempted=NULL,lease_until=NULL
             WHERE id=?1 AND attempted=?2 AND state='running'",
            params![job.id, at, until],
        )? == 1, "Lookup lease expired before budget wait");
        Ok(())
    }

    pub fn finish(&mut self, job: &Job, attempted: i64, reply: Reply) -> Result<&'static str> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now();
        let mut tries = job.tries;
        let (state, error, due) = match reply.outcome {
            Outcome::Found { stats, analyzed_at } => {
                let stats = stats.map(|map| serde_json::to_string(&map)).transpose()?;
                cache(
                    &tx,
                    job.indicator,
                    "found",
                    stats,
                    analyzed_at,
                    now,
                    7 * 86400,
                )?;
                ("completed", None, now)
            }
            Outcome::NoReport => {
                cache(&tx, job.indicator, "no_report", None, None, now, 86400)?;
                ("completed", None, now)
            }
            Outcome::Retry(reason) => {
                tries += 1;
                if tries < 3 {
                    ("retry_wait", Some(reason), now + 30 * (1 << (tries - 1)))
                } else {
                    ("failed", Some(reason), now)
                }
            }
            Outcome::RateLimited { code, until } => ("rate_limited", Some(code), until),
            Outcome::ConfigurationError => {
                ("configuration_error", Some("configuration_error"), now)
            }
            Outcome::Failed(code) => ("failed", Some(code), now),
        };
        ensure!(tx.execute(
            "UPDATE lookup_jobs SET state=?3,tries=?4,due=?5,lease_until=NULL WHERE id=?1 AND attempted=?2 AND state='running'",
            params![job.id,attempted,state,tries,due],
        )? == 1, "Lookup lease expired");
        tx.execute(
            "INSERT INTO lookup_attempts(job_id,attempted,http_status,result,error_code) VALUES (?1,?2,?3,?4,?5)",
            params![job.id,attempted,reply.status,state,error],
        )?;
        tx.commit()?;
        Ok(state)
    }
}

fn cache(
    db: &Connection,
    indicator: i64,
    status: &str,
    stats: Option<String>,
    analyzed: Option<i64>,
    at: i64,
    ttl: i64,
) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO reputation_cache(indicator_id,provider,report_status,stats_json,analyzed_at,looked_up_at,expires)
         VALUES (?1,'virustotal',?2,?3,?4,?5,?6)",
        params![indicator,status,stats,analyzed,at,at+ttl],
    )?;
    Ok(())
}

pub struct RateGate {
    db: Connection,
    key_id: String,
    interval: i64,
    daily_limit: i64,
}

impl RateGate {
    pub fn open(path: &Path, key_id: String, interval: i64, daily_limit: i64) -> Result<Self> {
        let db = open(path, RATE_DB, "CREATE TABLE request_budget(
            key_id TEXT PRIMARY KEY, day_start INTEGER NOT NULL, used INTEGER NOT NULL, next_at INTEGER NOT NULL
        )")?;
        Ok(Self {
            db,
            key_id,
            interval,
            daily_limit,
        })
    }

    pub fn reserve(&mut self, at: i64) -> Result<Option<i64>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let today = next_utc_day(at) - 86400;
        let (day, used, next): (i64, i64, i64) = tx
            .query_row(
                "SELECT day_start,used,next_at FROM request_budget WHERE key_id=?1",
                [&self.key_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .unwrap_or((today, 0, 0));
        let used = if day == today { used } else { 0 };
        let wait_until = if used >= self.daily_limit {
            next.max(next_utc_day(at))
        } else {
            next
        };
        if wait_until > at {
            return Ok(Some(wait_until));
        }
        tx.execute(
            "INSERT OR REPLACE INTO request_budget VALUES (?1,?2,?3,?4)",
            params![self.key_id, today, used + 1, at + self.interval],
        )?;
        tx.commit()?;
        Ok(None)
    }

    pub fn pause(&self, until: i64) -> Result<()> {
        self.db.execute(
            "UPDATE request_budget SET next_at=MAX(next_at,?2) WHERE key_id=?1",
            params![self.key_id, until],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn candidate(id: i64, value: &str) -> IndicatorCandidate {
        IndicatorCandidate {
            indicator_evidence_id: id,
            indicator_kind: "ip".into(),
            indicator_value: value.into(),
            node_name: None,
            pod_uid: None,
            host_pid: None,
            socket_id: Some(id),
            session_id: None,
            drift_id: None,
            file_path: None,
            recovered_bytes: None,
            size_bytes: None,
            hash_coverage: None,
        }
    }

    #[test]
    fn deduplicates_queue_and_reads_committed_report_by_case() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        let mut store = Store {
            db,
            case: "case-a".into(),
            run: "run".into(),
        };
        let mut candidates = vec![
            candidate(1, "1.1.1.1"),
            candidate(2, "1.1.1.1"),
            candidate(3, "10.0.0.1"),
            candidate(4, "8.8.8.8"),
        ];
        let mut file_hash = candidate(5, &"a".repeat(64));
        file_hash.indicator_kind = "sha256".into();
        candidates.push(file_hash);
        let mut url = candidate(6, "https://example.com/path");
        url.indicator_kind = "url".into();
        candidates.push(url);
        let scope = policy::LookupScope {
            cluster_cidrs: &[],
            approved_domains: &[],
            local_domains: &[],
        };
        assert_eq!(store.seed(&candidates, &scope)?, 2);
        assert_eq!(store.seed(&candidates, &scope)?, 2);
        assert_eq!(store.db.query_row(
            "SELECT COUNT(*) FROM evidence_links WHERE kind NOT IN ('ip','domain')",
            [], |r| r.get::<_, i64>(0)
        )?, 0);
        assert_eq!(
            store
                .db
                .query_row("SELECT COUNT(*) FROM lookup_jobs", [], |r| r
                    .get::<_, i64>(0))?,
            2
        );
        let (job, _) = store.next()?.unwrap();
        let at = now();
        assert!(store.claim(&job, at)?);
        assert!(!store.claim(&job, at)?);
        store.finish(
            &job,
            at,
            Reply {
                status: Some(200),
                outcome: Outcome::Found {
                    stats: Some(BTreeMap::from([("malicious".into(), 0)])),
                    analyzed_at: Some(at),
                },
            },
        )?;
        let (missing, _) = store.next()?.unwrap();
        let at = now();
        assert!(store.claim(&missing, at)?);
        store.finish(
            &missing,
            at,
            Reply {
                status: Some(404),
                outcome: Outcome::NoReport,
            },
        )?;
        store.case = "case-b".into();
        store.seed(&candidates, &scope)?;
        assert!(store.next()?.is_none());
        let found: (String, String) = store.db.query_row(
            "SELECT report_status,stats_json FROM case_indicators WHERE case_id='case-b' AND value=?1",
            [&job.value], |r| Ok((r.get(0)?,r.get(1)?))
        )?;
        assert_eq!(found, ("found".into(), r#"{"malicious":0}"#.into()));
        let absent: (String, Option<String>) = store.db.query_row(
            "SELECT report_status,stats_json FROM case_indicators WHERE case_id='case-b' AND value=?1",
            [&missing.value], |r| Ok((r.get(0)?,r.get(1)?))
        )?;
        assert_eq!(absent, ("no_report".into(), None));
        let excluded: String = store.db.query_row(
            "SELECT lookup_status FROM case_indicators WHERE case_id='case-b' AND value='10.0.0.1'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(excluded, "excluded");
        Ok(())
    }

    #[test]
    fn domain_allowlist_is_exact_and_internal_exclusions_win() {
        let mut row = candidate(1, "one.one.one.one");
        row.indicator_kind = "domain".into();
        let mut scope = policy::LookupScope {
            cluster_cidrs: &[],
            approved_domains: &[],
            local_domains: &[],
        };
        assert_eq!(
            policy::classify(&row, &scope).exclusion,
            Some("domain_not_approved")
        );

        let approved = vec![policy::domain_key("ONE.ONE.ONE.ONE.").unwrap()];
        scope.approved_domains = &approved;
        assert_eq!(policy::classify(&row, &scope).exclusion, None);
        row.indicator_value = "hidden.one.one.one.one".into();
        assert_eq!(
            policy::classify(&row, &scope).exclusion,
            Some("domain_not_approved")
        );

        row.indicator_value = "one.one.one.one".into();
        let internal = vec!["one.one.one".into()];
        scope.local_domains = &internal;
        assert_eq!(
            policy::classify(&row, &scope).exclusion,
            Some("internal_domain")
        );
    }
}
