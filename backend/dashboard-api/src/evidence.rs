use crate::{
    repository::Catalog,
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage_v13::QueryFilter;
use rusqlite::params;
use serde_json::json;

pub fn files(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let filter = QueryFilter {
        node: f.node.clone(),
        limit: f.limit,
        offset: f.offset.unwrap_or(0),
        ..Default::default()
    };
    let path = f.search.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let result = c
        .reader
        .files(&filter, None, path, None, false, false, false)?;
    Ok(serde_json::to_value(result)?)
}

pub fn shared_keys(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let limit = f.limit.unwrap_or(50);
    let offset = f.offset.unwrap_or(0);
    let conn = c.reader.connection();
    let total: usize = conn.query_row(
        "SELECT COUNT(*) FROM secrets WHERE secret_kind = 'symmetric_key' AND cross_pod_spread = 1",
        [],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare_cached(
        "SELECT secret_id, sha256_prefix, sighting_count, cross_node_spread
         FROM secrets WHERE secret_kind = 'symmetric_key' AND cross_pod_spread = 1
         ORDER BY cross_node_spread DESC, sighting_count DESC, secret_id
         LIMIT ?1 OFFSET ?2",
    )?;
    let items = stmt
        .query_map(params![limit, offset], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "fingerprint": row.get::<_, String>(1)?,
                "sighting_count": row.get::<_, i64>(2)?,
                "cross_node": row.get::<_, bool>(3)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"items": items, "total": total, "limit": limit, "offset": offset}))
}

pub fn key_holders(c: &Catalog, f: &Filters, id: Option<&str>) -> ApiResult {
    let id = id.ok_or(ApiError::Missing)?;
    let conn = c.reader.connection();
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM secrets WHERE secret_id = ?1
                      AND secret_kind = 'symmetric_key' AND cross_pod_spread = 1)",
        [id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(ApiError::Missing);
    }
    // Group sightings by owner. Retain rows with incomplete attribution and
    // exclude them from counts of distinct, identified Pods and processes.
    let mut stmt = conn.prepare_cached(
        "SELECT node_id, pod_uid, MAX(pod_namespace), MAX(pod_name), process_key,
                MAX(host_pid), MAX(comm), COUNT(*)
         FROM secret_sightings WHERE secret_id = ?1
         GROUP BY node_id, pod_uid, process_key,
                  CASE WHEN process_key IS NULL THEN host_pid END
         ORDER BY node_id, MAX(pod_name), MAX(host_pid), pod_uid, process_key",
    )?;
    let rows = stmt.query_map([id], |row| {
        let node = row.get::<_, String>(0)?;
        Ok((
            node,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<i64>>(5)?,
            row.get::<_, Option<String>>(6)?,
            row.get::<_, usize>(7)?,
        ))
    })?;
    let mut nodes = std::collections::HashSet::new();
    let mut pods = std::collections::HashSet::new();
    let mut processes = std::collections::HashSet::new();
    let mut sightings = 0;
    let mut holders = Vec::new();
    for row in rows {
        let (node, pod, namespace, pod_name, process, pid, comm, count) = row?;
        nodes.insert(node.clone());
        if let Some(uid) = pod {
            pods.insert(uid);
        }
        if let Some(key) = process {
            processes.insert((node.clone(), key));
        }
        sightings += count;
        holders.push(json!({
            "node": c.node_name(&node), "namespace": namespace, "pod": pod_name,
            "pid": pid, "process": comm, "sighting_count": count,
        }));
    }

    let mut result = f.page(holders);
    result["counts"] = json!({
        "nodes": nodes.len(), "pods": pods.len(), "processes": processes.len(),
        "sightings": sightings,
    });
    Ok(result)
}
