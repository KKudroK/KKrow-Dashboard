use crate::{config::Config, routes::ApiError};
use rrudrok_storage_v13::{AnalysisReader, QueryFilter};
use serde::Deserialize;
use serde_json::{json, to_value, Value};

#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Query {
    pub node: Option<String>,
    pub pod: Option<String>,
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
        ("pods", None) => {
            to_value(reader.pods(&filter, query.namespace.as_deref(), query.state.as_deref())?)?
        }
        ("processes", None) => to_value(reader.processes(
            &filter,
            query.lifecycle.as_deref(),
            None,
            query.comm.as_deref(),
            query.runtime.as_deref(),
            false,
            false,
        )?)?,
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
