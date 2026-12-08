use crate::{config::Config, routes::ApiError};
use rrudrok_storage_v13::{reader::Page, AnalysisReader, QueryFilter};
use serde::Deserialize;
use serde_json::{json, to_value, Value};
use std::net::IpAddr;

mod network_overview;

#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Query {
    pub node: Option<String>,
    pub pod: Option<String>,
    pub container_id: Option<String>,
    pub workload_scope: bool,
    pub pod_endpoint_scope: bool,
    pub pid: Option<i64>,
    pub target_id: Option<String>,
    pub limit: Option<usize>,
    pub offset: usize,
    pub namespace: Option<String>,
    pub state: Option<String>,
    pub lifecycle: Option<String>,
    pub comm: Option<String>,
    pub runtime: Option<String>,
    pub protocol: Option<String>,
    pub ip: Option<String>,
    pub port: Option<i64>,
    pub exact_endpoint: bool,
    pub module: Option<String>,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub status: Option<String>,
    pub value: Option<String>,
    pub verb: Option<String>,
    pub subject: Option<String>,
    pub object: Option<String>,
    pub certainty: Option<String>,
}

fn matches_endpoint(
    address: Option<&str>,
    port: Option<i64>,
    ip: IpAddr,
    expected_port: Option<i64>,
) -> bool {
    expected_port.is_none_or(|expected| port == Some(expected))
        && address
            .and_then(|value| value.parse::<IpAddr>().ok())
            .is_some_and(|address| address.to_canonical() == ip)
}

fn endpoint_page<T>(mut page: Page<T>, query: &Query, matches: impl FnMut(&T) -> bool) -> Page<T> {
    page.items.retain(matches);
    let total = page.items.len() as i64;
    let limit = query.limit.unwrap_or(50);
    let items = page.items.into_iter().skip(query.offset).take(limit).collect();
    Page::new(items, total, query.offset, limit)
}

impl Query {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !(1..=100).contains(&self.limit.unwrap_or(50))
            || self.offset > i32::MAX as usize
            || self.port.is_some_and(|port| !(0..=65535).contains(&port))
            || [
                &self.node,
                &self.pod,
                &self.container_id,
                &self.target_id,
                &self.namespace,
                &self.state,
                &self.lifecycle,
                &self.comm,
                &self.runtime,
                &self.protocol,
                &self.ip,
                &self.module,
                &self.name,
                &self.kind,
                &self.status,
                &self.value,
                &self.verb,
                &self.subject,
                &self.object,
                &self.certainty,
            ]
            .into_iter()
            .flatten()
            .any(|value| {
                value.is_empty() || value.len() > 256 || value.chars().any(char::is_control)
            })
        {
            return Err(ApiError::Invalid);
        }
        Ok(())
    }

    fn filter(&self) -> QueryFilter {
        QueryFilter {
            node: self.node.clone(),
            pod: self.pod.clone(),
            pid: self.pid,
            target_id: self.target_id.clone(),
            limit: Some(self.limit.unwrap_or(50)),
            offset: self.offset,
        }
    }
}

fn network_config(
    config: &Config,
    reader: &AnalysisReader,
    node: Option<String>,
) -> Result<network_overview::NetworkConfig, ApiError> {
    let scope = match std::fs::read(config.case_dir.join("case_scope.json")) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
        Err(e) => return Err(e.into()),
    };
    let namespaces = reader.namespaces(
        &QueryFilter {
            node,
            limit: Some(0),
            ..Default::default()
        },
        Some("net"),
        true,
        None,
    )?;
    Ok(network_overview::NetworkConfig {
        service_ips: scope
            .get("service_ips")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        host_netns: namespaces
            .items
            .into_iter()
            .map(|ns| (ns.node_id, ns.ns_inum))
            .collect(),
    })
}

pub fn read(
    config: &Config,
    collection: &str,
    query: &Query,
    id: Option<&str>,
) -> Result<Value, ApiError> {
    query.validate()?;
    let reader = AnalysisReader::open(&config.case_dir)?;
    let filter = query.filter();
    let exact_ip = if query.exact_endpoint {
        query.ip.as_deref().map(str::parse::<IpAddr>)
            .transpose().map_err(|_| ApiError::Invalid)?
            .map(|ip| ip.to_canonical())
    } else {
        None
    };
    // The reader accepts IP substrings and independent IP/port filters. Match the same
    // endpoint and compute the total before returning the requested page.
    let candidate_filter = if exact_ip.is_some() {
        QueryFilter {
            limit: Some(0),
            offset: 0,
            ..filter.clone()
        }
    } else {
        filter.clone()
    };
    let address_filter = exact_ip.map(|ip| match ip {
        IpAddr::V4(ip) => ip.to_string(),
        // Older records may use a different textual representation for an IPv6 address.
        IpAddr::V6(_) => ":".into(),
    });
    let candidate_ip = address_filter.as_deref().or(query.ip.as_deref());
    let data = match (collection, id) {
        ("summary", None) => to_value(reader.summary()?)?,
        ("network-config", None) => to_value(network_config(config, &reader, query.node.clone())?)?,
        ("network-overview", None) => to_value(network_overview::read(config, &reader, query)?)?,
        ("socket-references", None) => {
            to_value(reader.open_files(&filter, None, Some("socket"), None, false)?)?
        }
        ("pods", None) => {
            to_value(reader.pods(&filter, query.namespace.as_deref(), query.state.as_deref())?)?
        }
        ("processes", None) => {
            let mut process_filter = filter.clone();
            if query.workload_scope {
                if query.node.is_none() {
                    return Err(ApiError::Invalid);
                }
                // Apply exact workload membership before paginating the matching rows.
                process_filter.limit = Some(0);
                process_filter.offset = 0;
            }
            let page = reader.processes(
                &process_filter,
                query.lifecycle.as_deref(),
                None,
                query.comm.as_deref(),
                query.runtime.as_deref(),
                false,
                false,
            )?;
            if query.workload_scope {
                let mut items = page.items;
                items.retain(|p| {
                    p.pod_uid.as_deref().filter(|uid| !uid.is_empty()) == query.pod.as_deref()
                        && p.container_id == query.container_id
                });
                let total = items.len() as i64;
                let limit = query.limit.unwrap_or(50);
                let items = items.into_iter().skip(query.offset).take(limit).collect();
                to_value(Page::new(items, total, query.offset, limit))?
            } else {
                to_value(page)?
            }
        }
        ("sockets", None) => {
            let page = reader.sockets(
                &candidate_filter,
                query.protocol.as_deref(),
                query.state.as_deref(),
                candidate_ip,
                query.port,
                false,
                false,
                true,
            )?;
            to_value(if let Some(ip) = exact_ip {
                endpoint_page(page, query, |row| {
                    matches_endpoint(row.src_ip.as_deref(), row.src_port, ip, query.port)
                        || matches_endpoint(row.dst_ip.as_deref(), row.dst_port, ip, query.port)
                })
            } else {
                page
            })?
        }
        ("conntrack", None) => {
            let page = reader.conntrack(
                &candidate_filter,
                query.protocol.as_deref(),
                candidate_ip,
                query.port,
                false,
            )?;
            to_value(if let Some(ip) = exact_ip {
                endpoint_page(page, query, |row| {
                    [
                        (&row.orig_src_ip, row.orig_src_port),
                        (&row.orig_dst_ip, row.orig_dst_port),
                        (&row.reply_src_ip, row.reply_src_port),
                        (&row.reply_dst_ip, row.reply_dst_port),
                    ]
                    .into_iter()
                    .any(|(address, port)| matches_endpoint(Some(address), Some(port), ip, query.port))
                })
            } else {
                page
            })?
        }
        ("neighbors", None) => to_value(reader.neighbors(
            &filter,
            query.ip.as_deref(),
            None,
            None,
            query.state.as_deref(),
        )?)?,
        ("sessions", None) => to_value(reader.sessions(
            &filter,
            query.protocol.as_deref(),
            query.kind.as_deref(),
            None,
            None,
            false,
            query.value.as_deref(),
        )?)?,
        ("buffers", None) => {
            to_value(reader.data_buffers(&filter, query.kind.as_deref(), None, None, None)?)?
        }
        ("pod-diff", None) => {
            let has_comparisons: bool = reader.connection().query_row(
                "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'replica_differences')",
                [],
                |row| row.get(0),
            )?;
            if has_comparisons {
                to_value(reader.replica_differences(&filter, query.name.as_deref(), query.kind.as_deref(), None)?)?
            } else {
                to_value(Page::<Value>::new(Vec::new(), 0, query.offset, query.limit.unwrap_or(50)))?
            }
        }
        ("peer-relations", None) => {
            if query.pod_endpoint_scope {
                if query.pod.is_none() {
                    return Err(ApiError::Invalid);
                }
                let all = QueryFilter {
                    limit: Some(0),
                    offset: 0,
                    ..filter
                };
                let pods = reader.pods(&all, None, None)?.items;
                let endpoints: std::collections::HashSet<_> = pods.iter()
                    .map(|pod| (pod.node_id.as_str(), pod.pod_uid.as_str()))
                    .collect();
                let mut items = reader
                    .peer_relations(&all, None, None, query.kind.as_deref(), false)?
                    .items;
                items.retain(|row| {
                    row.src_pod_uid.as_deref()
                        .is_some_and(|uid| endpoints.contains(&(row.src_node_id.as_str(), uid)))
                        || row.dst_pod_uid.as_deref()
                            .is_some_and(|uid| endpoints.contains(&(row.dst_node_id.as_str(), uid)))
                });
                let total = items.len() as i64;
                let limit = query.limit.unwrap_or(50);
                let items = items.into_iter().skip(query.offset).take(limit).collect();
                to_value(Page::new(items, total, query.offset, limit))?
            } else {
                to_value(reader.peer_relations(&filter, None, None, query.kind.as_deref(), false)?)?
            }
        }
        ("code", None) => to_value(reader.code_units(
            &filter,
            query.module.as_deref(),
            query.name.as_deref(),
            query.kind.as_deref(),
            None,
            query.status.as_deref(),
            None,
        )?)?,
        ("code", Some(id)) => to_value(reader.code_unit_detail(&filter, id)?)?,
        ("indicators", None) => {
            to_value(reader.indicators(&filter, query.kind.as_deref(), query.value.as_deref())?)?
        }
        ("activities", None) => to_value(reader.activities(
            &filter,
            query.verb.as_deref(),
            query.subject.as_deref(),
            query.object.as_deref(),
            None,
            None,
            None,
            query.certainty.as_deref(),
            false,
            true,
        )?)?,
        _ => return Err(ApiError::Missing),
    };
    Ok(json!({ "case_id": config.case_id(), "data": data }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pod_diff_without_recorded_comparisons_returns_an_empty_page() {
        use clap::Parser;
        use std::time::{SystemTime, UNIX_EPOCH};

        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("dashboard-pod-diff-{}-{stamp}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let db = rusqlite::Connection::open(dir.join("analysis.db")).unwrap();
        db.execute_batch("PRAGMA user_version = 13;
            CREATE TABLE analysis_runs (run_id TEXT, started_at TEXT, view_state TEXT);
            INSERT INTO analysis_runs VALUES ('test', '2026-01-01', 'complete');")
            .unwrap();
        drop(db);
        let config = Config::parse_from(["dashboard", "--case-dir", dir.to_str().unwrap()]);
        let query = Query { limit: Some(3), offset: 2, ..Query::default() };
        let response = read(&config, "pod-diff", &query, None);
        std::fs::remove_file(dir.join("analysis.db")).unwrap();
        std::fs::remove_dir(dir).unwrap();

        assert_eq!(response.unwrap()["data"], json!({
            "items": [], "total": 0, "limit": 3, "offset": 2, "has_more": false
        }));
    }

    #[test]
    fn network_search_matches_one_endpoint_before_pagination() {
        let ip = "192.0.2.1".parse().unwrap();
        let rows = vec![
            [("192.0.2.12", 443), ("192.0.2.1", 80)],
            [("192.0.2.1", 443), ("192.0.2.12", 80)],
            [("192.0.2.12", 80), ("::ffff:192.0.2.1", 443)],
        ];
        let query = Query { limit: Some(1), offset: 1, ..Query::default() };
        let page = endpoint_page(Page::new(rows.clone(), 3, 0, 3), &query, |endpoints| {
            endpoints.iter().any(|(address, port)| matches_endpoint(Some(address), Some(*port), ip, Some(443)))
        });
        assert_eq!(page.total, 2);
        assert_eq!(page.items, rows[2..]);
    }
}
