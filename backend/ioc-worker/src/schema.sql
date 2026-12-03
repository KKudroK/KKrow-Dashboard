CREATE TABLE IF NOT EXISTS indicators (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    UNIQUE(kind, value)
);
CREATE TABLE IF NOT EXISTS evidence_links (
    case_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    original_value TEXT NOT NULL,
    evidence_id INTEGER NOT NULL,
    indicator_id INTEGER NOT NULL REFERENCES indicators(id),
    socket_id INTEGER,
    session_id TEXT,
    drift_id TEXT,
    exclusion TEXT,
    PRIMARY KEY(case_id, run_id, kind, original_value, evidence_id)
);
CREATE INDEX IF NOT EXISTS evidence_by_indicator ON evidence_links (case_id, run_id, indicator_id);
CREATE TABLE IF NOT EXISTS lookup_jobs (
    id INTEGER PRIMARY KEY,
    case_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    indicator_id INTEGER NOT NULL REFERENCES indicators(id),
    state TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL,
    attempted INTEGER,
    lease_until INTEGER,
    UNIQUE(case_id, run_id, indicator_id)
);
CREATE TABLE IF NOT EXISTS reputation_cache (
    indicator_id INTEGER PRIMARY KEY REFERENCES indicators(id),
    provider TEXT NOT NULL,
    report_status TEXT NOT NULL,
    stats_json TEXT,
    analyzed_at INTEGER,
    looked_up_at INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lookup_attempts (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES lookup_jobs(id),
    attempted INTEGER NOT NULL,
    http_status INTEGER,
    result TEXT NOT NULL,
    error_code TEXT
);
CREATE VIEW IF NOT EXISTS case_indicators AS
WITH links AS (
    SELECT case_id, run_id, kind, original_value, indicator_id,
           MAX(exclusion IS NULL) AS eligible, MIN(exclusion) AS exclusion
      FROM evidence_links GROUP BY case_id, run_id, kind, original_value, indicator_id
)
SELECT l.case_id, l.run_id, l.kind, l.original_value AS value,
       CASE WHEN l.eligible=0 AND l.kind='url' THEN 'local_only'
            WHEN l.eligible=0 THEN 'excluded'
            WHEN j.state IS NOT NULL THEN j.state
            WHEN r.indicator_id IS NOT NULL THEN 'completed' ELSE 'not_started' END AS lookup_status,
       l.exclusion AS lookup_reason,
       r.report_status, r.stats_json,
       strftime('%Y-%m-%dT%H:%M:%SZ', r.analyzed_at, 'unixepoch') AS vt_analyzed_at,
       strftime('%Y-%m-%dT%H:%M:%SZ', r.looked_up_at, 'unixepoch') AS looked_up_at
  FROM links l
  LEFT JOIN lookup_jobs j ON l.eligible=1 AND j.case_id=l.case_id AND j.run_id=l.run_id AND j.indicator_id=l.indicator_id
  LEFT JOIN reputation_cache r ON l.eligible=1 AND r.indicator_id=l.indicator_id;
CREATE VIEW IF NOT EXISTS case_lookup_activity AS
SELECT j.case_id, j.run_id, CAST(j.id AS TEXT) AS job_id, i.kind,
       COALESCE((SELECT MIN(l.original_value) FROM evidence_links l WHERE l.case_id=j.case_id
          AND l.run_id=j.run_id AND l.indicator_id=j.indicator_id AND l.exclusion IS NULL), i.value) AS value,
       j.state AS lookup_status,
       strftime('%Y-%m-%dT%H:%M:%SZ', j.attempted, 'unixepoch') AS attempted_at,
       CASE WHEN j.state IN ('pending','retry_wait','rate_limited')
            THEN strftime('%Y-%m-%dT%H:%M:%SZ', j.due, 'unixepoch') END AS next_attempt_at
  FROM lookup_jobs j JOIN indicators i ON i.id=j.indicator_id
 WHERE EXISTS (SELECT 1 FROM evidence_links l WHERE l.case_id=j.case_id AND l.run_id=j.run_id
     AND l.indicator_id=j.indicator_id AND l.exclusion IS NULL);
