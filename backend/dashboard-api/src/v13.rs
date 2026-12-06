use crate::{config::Config, routes::ApiError};
use rrudrok_storage_v13::{reader::Page, AnalysisReader, QueryFilter};
use serde::Deserialize;
use serde_json::{json, to_value, Value};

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
        ("sockets", None) => to_value(reader.sockets(
            &filter,
            query.protocol.as_deref(),
            query.state.as_deref(),
            query.ip.as_deref(),
            query.port,
            false,
            false,
            true,
        )?)?,
        ("conntrack", None) => to_value(reader.conntrack(
            &filter,
            query.protocol.as_deref(),
            query.ip.as_deref(),
            query.port,
            false,
        )?)?,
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
        ("pod-diff", None) => to_value(reader.replica_differences(
            &filter,
            query.name.as_deref(),
            query.kind.as_deref(),
            None,
        )?)?,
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
