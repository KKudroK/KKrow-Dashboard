use rrudrok_storage::{AnalysisReader, IndicatorCandidate};
use url::{Host, Url};

pub fn read(
    reader: &AnalysisReader,
    kind: Option<&str>,
) -> anyhow::Result<Vec<IndicatorCandidate>> {
    if !reader.caps.has_table("indicator_candidates") {
        return Ok(vec![]);
    }
    if kind.is_some_and(|kind| !matches!(kind, "ip" | "domain")) {
        return Ok(vec![]);
    }
    let mut rows = Vec::new();
    for candidate_kind in ["ip", "domain"] {
        if kind.is_none_or(|kind| kind == candidate_kind) {
            rows.extend(reader.indicator_candidates(Some(candidate_kind), usize::MAX, 0)?);
        }
    }
    rows.extend(
        reader
            .indicator_candidates(Some("url"), usize::MAX, 0)?
            .iter()
            .filter_map(url_host)
            .filter(|row| kind.is_none_or(|kind| kind == row.indicator_kind)),
    );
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
        indicator_evidence_id: row.indicator_evidence_id,
        indicator_kind: kind.into(),
        indicator_value: value,
        node_name: row.node_name.clone(),
        pod_uid: row.pod_uid.clone(),
        host_pid: row.host_pid,
        socket_id: row.socket_id,
        session_id: row.session_id.clone(),
        drift_id: None,
        file_path: None,
        recovered_bytes: None,
        size_bytes: None,
        hash_coverage: None,
    })
}
