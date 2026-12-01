use super::Node;
use rrudrok_storage::AnalysisReader;
use rusqlite::params;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(super) fn message(
    reader: &AnalysisReader,
    node: &Node<'_>,
    request: &Value,
    basis: &Value,
    input_id: Option<&str>,
) -> anyhow::Result<Value> {
    let address = basis["request_address"]
        .as_str()
        .or_else(|| request["address_or_offset"].as_str());
    let fields = match (request["target_id"].as_str(), input_id, address) {
        (Some(target), Some(input), Some(address)) => {
            request_fields(reader, node, target, input, address)?
        }
        _ => None,
    };
    let fields = fields.as_ref().filter(|fields| {
        fields["Method"]
            .as_str()
            .zip(request["method_or_status"].as_str())
            .is_some_and(|(a, b)| a == b)
            && fields["RequestURI"]
                .as_str()
                .zip(request["path_or_uri"].as_str())
                .is_some_and(|(a, b)| a == b)
    });
    let headers = fields
        .map(|fields| header_entries(&fields["Header"]))
        .unwrap_or_default();
    let empty = fields.is_some_and(|fields| has_empty_body(fields, basis["protocol"].as_str()));
    Ok(json!({
        "source": "go_request_fields",
        "host": basis["host"].as_str().or_else(|| fields.and_then(|fields| fields["Host"].as_str())),
        "request_remote": basis["request_remote"].as_str().or_else(|| fields.and_then(|fields| fields["RemoteAddr"].as_str())),
        "headers": headers,
        "body_status": if empty { "empty" } else { "unavailable" },
        "body": null,
        "wire": null,
    }))
}

fn request_fields(
    reader: &AnalysisReader,
    node: &Node<'_>,
    target: &str,
    input: &str,
    address: &str,
) -> anyhow::Result<Option<Value>> {
    if !has_columns(
        node,
        "runtime_objects",
        &[
            "record_id",
            "input_id",
            "target_id",
            "address",
            "type_name",
            "object_kind",
            "status",
        ],
    ) || !has_columns(
        node,
        "record_refs",
        &[
            "record_id",
            "input_id",
            "target_id",
            "kind",
            "sha256",
            "byte_length",
        ],
    ) {
        return Ok(None);
    }
    let Some(address_value) = address
        .strip_prefix("0x")
        .and_then(|address| u64::from_str_radix(address, 16).ok())
    else {
        return Ok(None);
    };
    let db = node.db;
    let mut stmt = db.prepare_cached(
        "SELECT r.record_id,r.sha256,r.byte_length FROM runtime_objects o
         JOIN record_refs r ON r.record_id=o.record_id AND r.input_id=o.input_id AND r.target_id=o.target_id
         WHERE o.target_id=?1 AND o.input_id=?2 AND o.address=?3
           AND o.type_name='http.Request' AND o.object_kind='go_value' AND o.status='observed'
           AND r.kind='go_object'
         LIMIT 2",
    )?;
    let mut rows = stmt.query(params![
        target,
        input,
        address_value.to_be_bytes().as_slice()
    ])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let id: String = row.get(0)?;
    let sha256: String = row.get(1)?;
    let byte_length: usize = row.get(2)?;
    if rows.next()?.is_some() || byte_length > 256 * 1024 {
        return Ok(None);
    }
    let qualified_id = format!("{}:{id}", node.id);
    for selector in [qualified_id.as_str(), id.as_str()] {
        let Ok(record) = reader.raw_pointer(selector) else {
            continue;
        };
        let serialized = serde_json::to_vec(&record)?;
        // A record identifier can recur on separately captured nodes.
        if serialized.len() == byte_length
            && hex::encode(Sha256::digest(&serialized)) == sha256
            && record["address"].as_str() == Some(address)
            && record["type_name"] == "http.Request"
        {
            return Ok(record
                .get("fields")
                .and_then(Value::as_object)
                .map(|fields| json!(fields)));
        }
    }
    Ok(None)
}

fn header_entries(header: &Value) -> Vec<Value> {
    header
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|entry| {
            entry["key"].as_str().into_iter().flat_map(move |name| {
                entry["value"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(move |value| {
                        let value = value.as_str()?;
                        // Object decoding can carry explicit placeholders in place of unread values.
                        if value.starts_with("<depth-limit:") || value.starts_with("<unreadable") {
                            return None;
                        }
                        Some(json!({"name": name, "value": value}))
                    })
            })
        })
        .collect()
}

fn has_empty_body(fields: &Value, protocol: Option<&str>) -> bool {
    matches!(protocol, Some("HTTP/1.0" | "HTTP/1.1"))
        && fields["ContentLength"].as_i64() == Some(0)
        && fields["TransferEncoding"]
            .as_array()
            .is_some_and(Vec::is_empty)
}

fn has_columns(node: &Node<'_>, table: &str, columns: &[&str]) -> bool {
    node.caps.has_table(table)
        && columns
            .iter()
            .all(|column| node.caps.has_col(table, column))
}

const OBSERVATION_LIMIT: usize = 16;

pub(super) fn process(node: &Node<'_>, key: Option<&str>) -> anyhow::Result<Value> {
    let mut open_files = Vec::new();
    let mut file_actions = Vec::new();
    let Some(key) =
        key.filter(|_| has_columns(node, "kernel_fds", &["process_key", "fd", "kind", "path"]))
    else {
        return Ok(
            json!({"open_files":open_files, "file_actions":file_actions, "more_open_files":false}),
        );
    };
    let observed = if node.caps.has_col("kernel_fds", "observed_process_key") {
        "AND k.observed_process_key=k.process_key"
    } else {
        ""
    };
    let files = format!("k.process_key=?1 AND k.kind='file' {observed}
        AND k.path IS NOT NULL AND trim(k.path)<>'' AND k.path NOT LIKE '[special_path_unrendered:%'");
    let db = node.db;
    let mut stmt = db.prepare_cached(&format!(
        "SELECT k.fd,k.path FROM kernel_fds k WHERE {files} ORDER BY k.fd,k.path LIMIT ?2",
    ))?;
    let mut rows = stmt.query(params![key, OBSERVATION_LIMIT + 1])?;
    while let Some(row) = rows.next()? {
        open_files.push(json!({"fd":row.get::<_,i64>(0)?, "path":row.get::<_,String>(1)?}));
    }
    let more_open_files = open_files.len() > OBSERVATION_LIMIT;
    open_files.truncate(OBSERVATION_LIMIT);
    if has_columns(node, "kernel_fds", &["file_address"])
        && has_columns(
            node,
            "kernel_thread_activities",
            &[
                "process_key",
                "tid",
                "target_fd",
                "target_file_address",
                "syscall_name",
            ],
        )
        && has_columns(
            node,
            "kernel_syscall_buffers",
            &[
                "process_key",
                "tid",
                "fd",
                "current_file_address",
                "argument",
                "role",
                "recovered_bytes",
            ],
        )
    {
        let mut stmt = db.prepare_cached(&format!(
            "SELECT DISTINCT a.syscall_name,k.fd,k.path FROM kernel_fds k
             JOIN kernel_thread_activities a ON a.process_key=k.process_key
                  AND a.target_fd=k.fd AND a.target_file_address=k.file_address
             JOIN kernel_syscall_buffers b ON b.process_key=a.process_key AND b.tid=a.tid
                  AND b.fd=k.fd AND b.current_file_address=k.file_address
             WHERE {files} AND b.recovered_bytes>0 AND
                 ((a.syscall_name='read' AND b.argument='0' AND b.role='read')
               OR (a.syscall_name='write' AND b.argument='1' AND b.role='write')
               OR (a.syscall_name='pread64' AND b.argument='17' AND b.role='read')
               OR (a.syscall_name='pwrite64' AND b.argument='18' AND b.role='write')
               OR (a.syscall_name='readv' AND b.argument='19' AND b.role='read')
               OR (a.syscall_name='writev' AND b.argument='20' AND b.role='write')
               OR (a.syscall_name='preadv' AND b.argument='295' AND b.role='read')
               OR (a.syscall_name='pwritev' AND b.argument='296' AND b.role='write'))
             ORDER BY k.fd,a.syscall_name,k.path LIMIT ?2",
        ))?;
        let mut rows = stmt.query(params![key, OBSERVATION_LIMIT])?;
        while let Some(row) = rows.next()? {
            file_actions.push(json!({
                "operation":row.get::<_,String>(0)?,
                "fd":row.get::<_,i64>(1)?,
                "path":row.get::<_,String>(2)?,
                "source":"kernel_syscall_buffer",
            }));
        }
    }
    Ok(json!({
        "open_files":open_files, "file_actions":file_actions, "more_open_files":more_open_files,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_length_and_chunked_encoding_do_not_prove_empty_request_body() {
        let body = |length, encoding| json!({"ContentLength":length,"TransferEncoding":encoding});
        assert!(has_empty_body(&body(Some(0), json!([])), Some("HTTP/1.1")));
        assert!(!has_empty_body(&body(None, json!([])), Some("HTTP/1.1")));
        assert!(!has_empty_body(
            &body(Some(0), json!(null)),
            Some("HTTP/1.1")
        ));
        assert!(!has_empty_body(
            &body(Some(0), json!(["chunked"])),
            Some("HTTP/1.1")
        ));
        assert!(!has_empty_body(&body(Some(0), json!([])), None));
    }

    #[test]
    fn repeated_header_values_are_kept_and_unread_placeholders_are_skipped() {
        let headers = json!([{"key":"X-Request-Id","value":["one","two"]},
            {"key":"X-Missing","value":["<depth-limit:string:0x1234>"]}]);
        assert_eq!(
            header_entries(&headers),
            vec![
                json!({"name":"X-Request-Id","value":"one"}),
                json!({"name":"X-Request-Id","value":"two"}),
            ]
        );
    }

    #[test]
    fn open_file_without_matching_syscall_buffer_does_not_create_action() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE kernel_fds(process_key TEXT, observed_process_key TEXT,
                                     fd INTEGER, kind TEXT, path TEXT, file_address TEXT);
             CREATE TABLE kernel_thread_activities(process_key TEXT, tid INTEGER, target_fd INTEGER,
                                                  target_file_address TEXT, syscall_name TEXT);
             CREATE TABLE kernel_syscall_buffers(process_key TEXT, tid INTEGER, fd INTEGER,
                                                current_file_address TEXT, argument TEXT, role TEXT,
                                                recovered_bytes INTEGER);
             INSERT INTO kernel_fds VALUES('p','p',4,'file','/task.txt','0x80');
             INSERT INTO kernel_thread_activities VALUES('p',1,4,'0x80','read');
             INSERT INTO kernel_syscall_buffers VALUES
                 ('p',1,4,'0x90','0','read',4),('p',2,4,'0x80','0','read',4),
                 ('q',1,4,'0x80','0','read',4),('p',1,4,'0x80','1','write',4);",
        )
        .unwrap();
        let caps = rrudrok_storage::reader::DbCapabilities::inspect(&db).unwrap();
        let node = Node {
            id: "node".into(),
            name: "node".into(),
            db: &db,
            caps: &caps,
            merged: false,
        };
        let observed = process(&node, Some("p")).unwrap();
        assert_eq!(observed["open_files"], json!([{"fd":4,"path":"/task.txt"}]));
        assert_eq!(observed["file_actions"], json!([]));
        db.execute(
            "INSERT INTO kernel_syscall_buffers VALUES('p',1,4,'0x80','0','read',4)",
            [],
        )
        .unwrap();
        assert_eq!(
            process(&node, Some("p")).unwrap()["file_actions"],
            json!([{"operation":"read","fd":4,"path":"/task.txt","source":"kernel_syscall_buffer"}])
        );
    }
}
