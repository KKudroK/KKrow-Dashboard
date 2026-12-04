use crate::repository::id;
use rrudrok_storage_v13::ActivityView;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeSet, HashMap};

pub(crate) struct GraphIndex {
    // Same row order as the catalog's immutable activity list.
    pub endpoints: Vec<(String, String)>,
    pub row_by_id: HashMap<i64, usize>,
    blob_lengths: HashMap<String, i64>,
}

fn entity(kind: &str, node: &str, key: &str) -> String {
    id("entity", (kind, node, key))
}

impl GraphIndex {
    pub fn load(db: &Connection, activities: &[ActivityView]) -> anyhow::Result<Self> {
        let mut sizes = db.prepare(
            "SELECT lower(hex(b.sha256)), b.raw_length FROM
             (SELECT DISTINCT content_sha256 FROM activities WHERE content_sha256 IS NOT NULL) a
             JOIN content_blobs b ON b.sha256 = a.content_sha256",
        )?;
        let blob_lengths = sizes
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;

        // Resolve the actual handle before using a materialized file reference.
        let mut fd_inode = db.prepare(
            "SELECT hex(inode_addr_be) FROM open_files WHERE node_id=?1 AND process_key=?2
             AND fd=?3 AND path=?4 AND inode_addr_be IS NOT NULL AND inode_addr_be != zeroblob(8)",
        )?;
        let mut exe_inode = db.prepare(
            "SELECT hex(exe_inode_addr_be) FROM processes WHERE node_id=?1 AND process_key=?2
             AND exe_path=?3 AND exe_inode_addr_be IS NOT NULL AND exe_inode_addr_be != zeroblob(8)",
        )?;
        // All cited mappings must resolve to the same backing inode on this node.
        let mut library_inode = db.prepare(
            "SELECT CASE WHEN count(*) = count(v.inode_addr_be)
                         AND min(v.inode_addr_be) = max(v.inode_addr_be)
                         THEN hex(min(v.inode_addr_be)) END
             FROM activity_evidence e LEFT JOIN vmas v
               ON v.node_id=e.node_id AND v.process_key=?3 AND v.start_va_be=e.address_be
              AND v.path=?4 AND v.inode_addr_be != zeroblob(8)
             WHERE e.activity_id=?1 AND e.node_id=?2 AND e.source_table='vmas'",
        )?;
        let mut references = db.prepare(
            "SELECT e.source_table,e.source_key,d.file_id FROM activity_evidence e
             LEFT JOIN drift_files d ON e.source_table='drift_files' AND d.node_id=e.node_id
                AND d.drift_id=e.source_key
             WHERE e.activity_id=?1 AND e.node_id=?2
                AND e.source_table IN ('files','file_extents','drift_files')",
        )?;
        let mut file = db.prepare(
            "SELECT CASE WHEN inode_addr_be IS NULL OR inode_addr_be=zeroblob(8)
                THEN 'id:' || file_id ELSE 'inode:' || hex(inode_addr_be) END
             FROM files WHERE node_id=?1 AND file_id=?2 AND path=?3",
        )?;
        let mut endpoints = Vec::with_capacity(activities.len());
        let mut row_by_id = HashMap::with_capacity(activities.len());
        for a in activities {
            let source = if a.subject_kind == "unknown" {
                match a.subject_id.strip_prefix("pod:") {
                    Some(uid)
                        if !uid.is_empty()
                            && a.subject_pod_uid.as_deref().is_none_or(|p| p == uid) =>
                    {
                        entity("pod", &a.node_id, uid)
                    }
                    _ if matches!(a.subject_id.as_str(), "" | "unknown" | "?") => {
                        id("entity", ("unresolved-subject", &a.node_id, a.activity_id))
                    }
                    _ => id(
                        "entity",
                        ("unknown", &a.node_id, &a.subject_pod_uid, &a.subject_id),
                    ),
                }
            } else {
                entity(&a.subject_kind, &a.node_id, &a.subject_id)
            };
            let node = a.dst_node_id.as_deref().unwrap_or(&a.node_id);
            let target = if a.object_kind == "file" {
                let mut inode: Option<String> = None;
                if a.subject_kind == "process" && node == a.node_id {
                    if let Some(fd) = a.detail_json.get("fd").and_then(|v| v.as_i64()) {
                        inode = fd_inode
                            .query_row(params![node, a.subject_id, fd, a.object_id], |r| r.get(0))
                            .optional()?;
                    }
                    if inode.is_none() && a.verb == "exec" {
                        inode = exe_inode
                            .query_row(params![node, a.subject_id, a.object_id], |r| r.get(0))
                            .optional()?;
                    }
                }
                let mut keys = BTreeSet::new();
                if let Some(address) = inode {
                    keys.insert(format!("inode:{address}"));
                } else {
                    let mut rows = references.query(params![a.activity_id, node])?;
                    while let Some(row) = rows.next()? {
                        let table: String = row.get(0)?;
                        let key: String = row.get(1)?;
                        let file_id = match table.as_str() {
                            "files" => Some(key),
                            "file_extents" => key.rsplit_once(':').map(|(fid, _)| fid.to_owned()),
                            _ => row.get(2)?,
                        };
                        if let Some(key) = file
                            .query_row(params![node, file_id, a.object_id], |r| {
                                r.get::<_, String>(0)
                            })
                            .optional()?
                        {
                            keys.insert(key);
                        }
                    }
                }
                if keys.len() == 1 {
                    entity("file", node, keys.first().unwrap())
                } else {
                    id("entity", ("unresolved-file", node, a.activity_id))
                }
            } else if a.object_kind == "library" {
                let inode: Option<String> = if a.subject_kind == "process" && node == a.node_id {
                    library_inode.query_row(
                        params![a.activity_id, node, a.subject_id, a.object_id],
                        |r| r.get(0),
                    )?
                } else {
                    None
                };
                match inode {
                    Some(address) => entity("library", node, &address),
                    None => id("entity", ("unresolved-library", node, a.activity_id)),
                }
            } else {
                entity(&a.object_kind, node, &a.object_id)
            };
            row_by_id.insert(a.activity_id, endpoints.len());
            endpoints.push((source, target));
        }
        Ok(Self {
            endpoints,
            row_by_id,
            blob_lengths,
        })
    }

    pub fn recovered_bytes(&self, a: &ActivityView) -> Option<i64> {
        self.blob_lengths.get(a.content_sha256.as_ref()?).copied()
    }
}
