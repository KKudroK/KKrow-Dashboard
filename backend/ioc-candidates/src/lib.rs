use rrudrok_storage::{AnalysisReader, IndicatorCandidate, QueryFilter};
use std::collections::HashMap;
use url::{Host, Url};

pub fn is_complete_file_hash(row: &IndicatorCandidate) -> bool {
    row.indicator_kind == "sha256"
        && row.hash_coverage.as_deref() == Some("complete")
        && row
            .recovered_bytes
            .zip(row.size_bytes)
            .is_some_and(|(recovered, size)| recovered == size && size > 0)
        && row.indicator_value.len() == 64
        && row
            .indicator_value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
}

pub fn read(
    reader: &AnalysisReader,
    kind: Option<&str>,
) -> anyhow::Result<Vec<IndicatorCandidate>> {
    let unlimited = QueryFilter {
        limit: Some(0),
        ..Default::default()
    };
    let node_names: HashMap<String, String> = reader
        .nodes(&unlimited)?
        .items
        .into_iter()
        .map(|n| (n.node_id, n.node_name))
        .collect();

    let to_candidate = |v: rrudrok_storage::IndicatorView| IndicatorCandidate {
        indicator_id: v.indicator_id,
        indicator_kind: v.indicator_kind,
        indicator_value: v.indicator_value,
        node_name: node_names.get(&v.node_id).cloned(),
        node_id: v.node_id,
        pod_uid: v.pod_uid,
        process_key: v.process_key,
        host_pid: v.host_pid,
        source_table: v.source_table,
        source_key: v.source_key,
        file_path: v.file_path,
        recovered_bytes: v.recovered_bytes,
        size_bytes: v.size_bytes,
        hash_coverage: v.hash_coverage,
    };

    let mut rows: Vec<IndicatorCandidate> = reader
        .indicators(&unlimited, kind, None)?
        .items
        .into_iter()
        .map(to_candidate)
        .collect();

    if kind.is_none_or(|k| matches!(k, "ip" | "domain")) {
        let hosts: Vec<IndicatorCandidate> = if kind.is_none() {
            rows.iter().filter_map(url_host).collect()
        } else {
            reader
                .indicators(&unlimited, Some("url"), None)?
                .items
                .into_iter()
                .map(to_candidate)
                .filter_map(|row| url_host(&row))
                .collect()
        };
        rows.extend(
            hosts
                .into_iter()
                .filter(|row| kind.is_none_or(|k| k == row.indicator_kind)),
        );
    }
    Ok(rows)
}

fn url_host(row: &IndicatorCandidate) -> Option<IndicatorCandidate> {
    if row.indicator_kind != "url" {
        return None;
    }
    let url = Url::parse(&row.indicator_value).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let (kind, value) = match url.host()? {
        Host::Domain(host) => ("domain", host.trim_end_matches('.').to_ascii_lowercase()),
        Host::Ipv4(ip) => ("ip", ip.to_string()),
        Host::Ipv6(ip) => ("ip", ip.to_string()),
    };
    Some(IndicatorCandidate {
        indicator_id: row.indicator_id,
        indicator_kind: kind.into(),
        indicator_value: value,
        node_id: row.node_id.clone(),
        node_name: row.node_name.clone(),
        pod_uid: row.pod_uid.clone(),
        process_key: row.process_key.clone(),
        host_pid: row.host_pid,
        source_table: row.source_table.clone(),
        source_key: row.source_key.clone(),
        file_path: None,
        recovered_bytes: None,
        size_bytes: None,
        hash_coverage: None,
    })
}
