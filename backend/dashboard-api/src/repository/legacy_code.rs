use rrudrok_storage::AnalysisReader;
use rusqlite::CachedStatement;
use serde_json::{Map, Value};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};

pub(super) struct Records<'a> {
    query: CachedStatement<'a>,
    root: PathBuf,
    packs: HashMap<String, Option<File>>,
}

impl<'a> Records<'a> {
    // Legacy analyses keep representations in external packs. Reuse each open file
    // across the page. Embedded packs remain the responsibility of AnalysisReader.
    pub(super) fn open(reader: &'a AnalysisReader, source: Option<&str>) -> Option<Self> {
        let (conn, caps, dir) = match source {
            Some(id) => {
                let node = reader.sub_nodes.iter().find(|node| node.node_id == id)?;
                (&node.conn, &node.caps, &node.dir)
            }
            None => (&reader.conn, &reader.caps, &reader.out_dir),
        };
        if caps.has_table("evidence_pack_chunks") || !caps.has_table("record_refs") {
            return None;
        }
        let query = conn
            .prepare_cached(
                "SELECT cr.kind, rr.path, rr.byte_offset, rr.byte_length
                 FROM code_representations cr
                 JOIN record_refs rr ON rr.record_id = cr.record_id
                 WHERE cr.unit_id = ?1 AND cr.kind IN ('control_flow', 'pseudocode', 'rust_like')
                   AND rr.byte_offset >= 0 AND rr.byte_length BETWEEN 0 AND 2097152
                 ORDER BY rr.byte_offset, cr.representation_id",
            )
            .ok()?;
        Some(Self {
            query,
            root: dir.canonicalize().ok()?,
            packs: HashMap::new(),
        })
    }

    pub(super) fn read(&mut self, unit: &str) -> rusqlite::Result<Value> {
        let mut rows = self.query.query([unit])?;
        let mut records = Map::new();
        while let Some(row) = rows.next()? {
            let kind: String = row.get(0)?;
            let path: String = row.get(1)?;
            let offset: u64 = row.get(2)?;
            let length: usize = row.get(3)?;
            let file = self
                .packs
                .entry(path.clone())
                .or_insert_with(|| open_pack(&self.root, Path::new(&path)));
            if let Some(file) = file {
                let mut bytes = vec![0; length];
                if file.seek(SeekFrom::Start(offset)).is_ok() && file.read_exact(&mut bytes).is_ok()
                {
                    if let Ok(record) = serde_json::from_slice(&bytes) {
                        records.insert(kind, record);
                    }
                }
            }
        }
        Ok(Value::Object(records))
    }
}

fn open_pack(root: &Path, path: &Path) -> Option<File> {
    if !path
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    let path = root.join(path).canonicalize().ok()?;
    path.starts_with(root)
        .then(|| File::open(path).ok())
        .flatten()
}
