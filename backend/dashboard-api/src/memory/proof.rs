use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn text<'a>(row: &'a Value, key: &str) -> Result<&'a str> {
    row[key]
        .as_str()
        .with_context(|| format!("Missing evidence column {key}"))
}
fn num(row: &Value, key: &str) -> Result<i64> {
    row[key]
        .as_i64()
        .with_context(|| format!("Missing evidence row key {key}"))
}

fn field(db: &Connection, kind: &str, addr: &str, member: &str) -> Result<Option<Value>> {
    let addr = addr.trim_start_matches("0x");
    let mut get = db.prepare_cached(
        "SELECT status,value_text,inline_bytes,field_address,bit_width FROM kernel_field_reads
        WHERE owner_type=?1 AND owner_address=?2 AND member=?3",
    )?;
    let Some(mut out)=get.query_row(params![kind,addr,member],|r|Ok(json!({
        "input_id":"lime:primary","type":kind,"member":member,"status":r.get::<_,String>(0)?,"value":r.get::<_,Option<String>>(1)?,
        "bytes_hex":r.get::<_,Option<Vec<u8>>>(2)?.map(hex::encode),"address":r.get::<_,Option<String>>(3)?.map(|a|format!("0x{a}")),
        "bit_width":r.get::<_,Option<i64>>(4)?
    }))).optional()? else{return Ok(None)};
    let mut spans = db.prepare_cached(
        "SELECT source_offset,physical_address,byte_length,relative_offset FROM kernel_field_spans
        WHERE owner_type=?1 AND owner_address=?2 AND member=?3 ORDER BY relative_offset LIMIT 17",
    )?;
    let mut parts=spans.query_map(params![kind,addr,member],|r|Ok(json!({
        "source_offset":r.get::<_,i64>(0)?,"physical_address":format!("0x{}",r.get::<_,String>(1)?),
        "length":r.get::<_,i64>(2)?,"relative_offset":r.get::<_,i64>(3)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    out["more_spans"] = json!(parts.len() > 16);
    parts.truncate(16);
    out["spans"] = json!(parts);
    Ok(Some(out))
}

fn add_fields(
    out: &mut Vec<Value>,
    db: &Connection,
    ty: &str,
    address: &str,
    members: &[&str],
) -> Result<()> {
    for m in members {
        if let Some(f) = field(db, ty, address, m)? {
            out.push(f)
        }
    }
    Ok(())
}

pub(super) fn resource(db: &Connection, row: &mut Value) -> Result<()> {
    let fd = num(row, "fd_row_id")?;
    let mut fields = Vec::new();
    add_fields(
        &mut fields,
        db,
        "file",
        text(row, "file_key")?,
        &["f_op", "private_data"],
    )?;
    if let (Some(ty), Some(addr)) = (row["target_type"].as_str(), row["target_address"].as_str()) {
        let names: &[&str] = match ty {
            "pipe_inode_info" => &[
                "head",
                "tail",
                "head_tail",
                "readers",
                "writers",
                "ring_size",
                "max_usage",
                "files",
            ],
            "eventfd_ctx" => &["count", "id", "flags"],
            "eventpoll" => &[
                "rdllist",
                "rbr",
                "ovflist",
                "file",
                "user",
                "busy_poll_usecs",
                "busy_poll_budget",
            ],
            _ => &[],
        };
        add_fields(&mut fields, db, ty, addr, names)?;
        row["target_address"] = json!(format!("0x{addr}"));
    }
    let total: i64 = db.query_row(
        "SELECT count(DISTINCT object_id) FROM memory_resource_objects WHERE fd_row_id=?",
        [fd],
        |r| r.get(0),
    )?;
    let mut stmt=db.prepare_cached("SELECT o.object_id,o.type_name,lower(hex(o.address)),count(*) FROM memory_resource_objects b
        JOIN runtime_objects o ON o.object_id=b.object_id WHERE b.fd_row_id=? GROUP BY o.object_id ORDER BY o.object_id LIMIT 16")?;
    let mut bindings = db.prepare_cached(
        "SELECT binding_id FROM memory_resource_objects
        WHERE fd_row_id=? AND object_id=? ORDER BY binding_id LIMIT 16",
    )?;
    let objects = stmt
        .query_map([fd], |r| {
            let object_id = r.get::<_, String>(0)?;
            let ids = bindings
                .query_map(params![fd, object_id], |b| b.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(
                json!({"object_id":object_id,"binding_count":r.get::<_,i64>(3)?,"binding_ids":ids,
        "type_name":r.get::<_,Option<String>>(1)?,"address":r.get::<_,String>(2)?}),
            )
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    row["fields"] = json!(fields);
    row["go_object_count"] = json!(total);
    row["go_objects"] = json!(objects);
    Ok(())
}

pub(super) fn filter(db: &Connection, row: &mut Value) -> Result<()> {
    let mut fields = Vec::new();
    add_fields(
        &mut fields,
        db,
        "sock",
        text(row, "socket_address")?,
        &["sk_filter"],
    )?;
    // Follow only the ISF-declared pointer type that the analyzer used for this instance.
    if row["declared_filter_type"] == "sk_filter" {
        let filter_address = text(row, "filter_address")?;
        add_fields(&mut fields, db, "sk_filter", filter_address, &["prog"])?;
        if let Some(addr) = row["program_address"]
            .as_str()
            .filter(|_| row["declared_program_type"] == "bpf_prog")
        {
            add_fields(&mut fields, db, "bpf_prog", addr, &["type", "len", "tag"])?;
        }
    }
    row["fields"] = json!(fields);
    Ok(())
}

// Return a register's captured storage bytes from all overlapping pieces of its NT_PRSTATUS
// record. The file address is absolute; chunk offsets are relative to the PT_NOTE segment.
fn registers(db: &Connection, note: i64) -> Result<Vec<Value>> {
    let mut stmt=db.prepare_cached("SELECT n.input_id,n.segment_index,f.name,f.value,n.descriptor_offset+f.descriptor_offset,
        f.byte_length,s.file_offset FROM elf_note_fields f JOIN elf_notes n USING(note_id)
        JOIN elf_note_segments s USING(input_id,segment_index) WHERE f.note_id=? AND f.name IN ('rip','rsp') ORDER BY f.descriptor_offset")?;
    let mut chunks=db.prepare_cached("SELECT relative_offset,substr(data,max(?3-relative_offset,0)+1,
        min(length(data),?4-relative_offset)-max(?3-relative_offset,0)) FROM elf_note_chunks
        WHERE input_id=?1 AND segment_index=?2 AND relative_offset<?4 AND relative_offset+length(data)>?3 ORDER BY relative_offset")?;
    let mut rows = stmt.query([note])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let input: String = r.get(0)?;
        let index: i64 = r.get(1)?;
        let offset: i64 = r.get(4)?;
        let length: i64 = r.get(5)?;
        anyhow::ensure!((1..=32).contains(&length), "Invalid saved register size");
        let base: i64 = r.get(6)?;
        let relative = offset
            .checked_sub(base)
            .filter(|v| *v >= 0)
            .context("Invalid register offset")?;
        let end = relative
            .checked_add(length)
            .context("Invalid register size")?;
        let mut pieces = chunks.query(params![input, index, relative, end])?;
        let mut bytes = Vec::new();
        let mut spans = Vec::new();
        let mut cursor = relative;
        let mut complete = true;
        while let Some(piece) = pieces.next()? {
            let at = piece.get::<_, i64>(0)?.max(relative);
            let raw = piece.get_ref(1)?.as_blob()?;
            complete &= at == cursor;
            spans.push(json!({"source_offset":base+at,"length":raw.len(),"relative_offset":at-relative,"physical_address":null}));
            bytes.extend_from_slice(raw);
            cursor = at + raw.len() as i64;
        }
        complete &= cursor == end && bytes.len() == length as usize;
        out.push(json!({"input_id":input,"type":"NT_PRSTATUS","member":r.get::<_,String>(2)?,
            "status":if complete {"observed"}else{"partial"},"value":r.get::<_,String>(3)?,"bytes_hex":complete.then(||hex::encode(bytes)),
            "address":null,"bit_width":length*8,"spans":spans}));
    }
    Ok(out)
}

pub(super) fn thread(db: &Connection, row: &mut Value) -> Result<()> {
    let note = num(row, "note_id")?;
    let mut functions = db.prepare_cached(
        "SELECT DISTINCT u.name FROM elf_thread_code x JOIN code_units u USING(unit_id)
        WHERE x.note_id=? AND u.name IS NOT NULL ORDER BY u.name LIMIT 16",
    )?;
    row["functions"] = json!(functions
        .query_map([note], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?);
    let mut stacks=db.prepare_cached("SELECT DISTINCT g.goid FROM elf_thread_go_stacks x JOIN goroutines g ON g.id=x.goroutine_id
        WHERE x.note_id=? ORDER BY g.goid LIMIT 16")?;
    row["goroutines"] = json!(stacks
        .query_map([note], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?);
    row["fields"] = json!(registers(db, note)?);
    Ok(())
}

pub(super) fn stack(db: &Connection, row: &mut Value) -> Result<()> {
    row["frames"] = json!([]);
    row["frames_status"] = json!("unavailable");
    let target = text(row, "target")?;
    let Some(ordinal) = text(row, "locator")?
        .strip_prefix(&format!("/goroutines/{target}/"))
        .and_then(|x| x.parse::<u64>().ok())
    else {
        return Ok(());
    };
    let mut find=db.prepare_cached("SELECT record_id,path,byte_offset,byte_length,sha256 FROM record_refs
        WHERE input_id=?1 AND target_id=?2 AND kind='frames' AND source_pointer=?3 ORDER BY record_id LIMIT 2")?;
    let mut matches = find.query(params![
        text(row, "input_id")?,
        target,
        format!("/goroutines/{ordinal}")
    ])?;
    let Some(r) = matches.next()? else {
        return Ok(());
    };
    let record: String = r.get(0)?;
    let pack: String = r.get(1)?;
    let start: i64 = r.get(2)?;
    let len: i64 = r.get(3)?;
    let hash: String = r.get(4)?;
    if matches.next()?.is_some() || !(1..=1024 * 1024).contains(&len) {
        return Ok(());
    }
    let end = start
        .checked_add(len)
        .context("Invalid frame record size")?;
    let mut q=db.prepare_cached("SELECT byte_offset,substr(data,max(?2-byte_offset,0)+1,min(length(data),?3-byte_offset)-max(?2-byte_offset,0))
        FROM evidence_pack_chunks WHERE pack_path=?1 AND byte_offset BETWEEN ?4 AND ?3 AND byte_offset<?3 ORDER BY byte_offset")?;
    let mut data = Vec::with_capacity(len as usize);
    let mut chunks = q.query(params![pack, start, end, start / 262144 * 262144])?;
    while let Some(chunk) = chunks.next()? {
        let offset = chunk.get::<_, i64>(0)?.max(start);
        if offset != start + data.len() as i64 {
            return Ok(());
        }
        data.extend_from_slice(chunk.get_ref(1)?.as_blob()?);
    }
    if data.len() != len as usize || !hex::encode(Sha256::digest(&data)).eq_ignore_ascii_case(&hash)
    {
        return Ok(());
    }
    let payload: Value = serde_json::from_slice(&data)?;
    let goid = match &payload["goid"] {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    };
    if goid.as_deref() != row["goroutine_id"].as_str() {
        return Ok(());
    }
    if let Some(frames) = payload["frames"].as_array() {
        row["frames"] = json!(frames
            .iter()
            .take(32)
            .map(|f| json!({"name":f["function"],"address":f["pc"],"status":f["frame_status"]}))
            .collect::<Vec<_>>());
        row["frames_status"] = json!(if frames.len() > 32 {
            "partial"
        } else {
            "available"
        });
        row["frame_record_id"] = json!(record);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn register_proof_keeps_offsets_and_never_fills_missing_bytes() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE elf_notes(note_id INTEGER,input_id TEXT,segment_index INTEGER,descriptor_offset INTEGER);
            CREATE TABLE elf_note_segments(input_id TEXT,segment_index INTEGER,file_offset INTEGER);
            CREATE TABLE elf_note_fields(note_id INTEGER,name TEXT,value TEXT,descriptor_offset INTEGER,byte_length INTEGER);
            CREATE TABLE elf_note_chunks(input_id TEXT,segment_index INTEGER,relative_offset INTEGER,data BLOB);
            INSERT INTO elf_notes VALUES(1,'core:1',2,103); INSERT INTO elf_note_segments VALUES('core:1',2,100);
            INSERT INTO elf_note_fields VALUES(1,'rip','0',1,4);
            INSERT INTO elf_note_chunks VALUES('core:1',2,0,x'010203040000'),('core:1',2,6,x'0000'),
                                              ('core:other',2,6,x'ffff');")?;
        let fields = registers(&db, 1)?;
        assert_eq!(fields[0]["bytes_hex"], "00000000");
        assert_eq!(fields[0]["spans"][0]["source_offset"], 104);
        assert_eq!(fields[0]["spans"][1]["source_offset"], 106);
        db.execute(
            "DELETE FROM elf_note_chunks WHERE input_id='core:1' AND relative_offset=6",
            [],
        )?;
        let fields = registers(&db, 1)?;
        assert_eq!(fields[0]["status"], "partial");
        assert!(fields[0]["bytes_hex"].is_null());
        assert_eq!(fields[0]["spans"].as_array().unwrap().len(), 1);
        Ok(())
    }

    #[test]
    fn matching_file_location_requires_saved_goroutine_identity_and_digest() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE record_refs(record_id TEXT,path TEXT,byte_offset INTEGER,byte_length INTEGER,sha256 TEXT,
            input_id TEXT,target_id TEXT,kind TEXT,source_pointer TEXT);
            CREATE TABLE evidence_pack_chunks(pack_path TEXT,byte_offset INTEGER,data BLOB);")?;
        let original=br#"{"goid":"17","frames":[{"function":"main.f","pc":"0x123","frame_status":"valid"}]}"#;
        let hash = hex::encode(Sha256::digest(original));
        db.execute("INSERT INTO record_refs VALUES('record','pack',0,?,?,'core:42','42','frames','/goroutines/3')",params![original.len(),hash])?;
        db.execute(
            "INSERT INTO evidence_pack_chunks VALUES('pack',0,?)",
            [original.as_slice()],
        )?;
        let make_row = || json!({"target":"42","input_id":"core:42","locator":"/goroutines/42/3","goroutine_id":"17"});
        let mut selected = make_row();
        stack(&db, &mut selected)?;
        assert_eq!(selected["frames"][0]["name"], "main.f");
        let mut other = make_row();
        other["goroutine_id"] = json!("18");
        stack(&db, &mut other)?;
        assert_eq!(other["frames_status"], "unavailable");
        db.execute("UPDATE record_refs SET sha256='invalid'", [])?;
        let mut corrupt = make_row();
        stack(&db, &mut corrupt)?;
        assert_eq!(corrupt["frames_status"], "unavailable");
        Ok(())
    }
}
