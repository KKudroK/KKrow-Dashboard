use anyhow::{Context, Result};
use rrudrok_storage_v13::{parse_hex_addr, read_blob_bytes, StoredFunctionFlow};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

mod cycles;
pub(super) mod listing;
mod source_lines;

fn decode_flow(db: &Connection, digest: &str) -> Result<StoredFunctionFlow> {
    let mut hash = [0u8; 32];
    hex::decode_to_slice(digest, &mut hash).context("Invalid function detail digest")?;
    let bytes =
        read_blob_bytes(db, &hash)?.context("Referenced function detail blob is missing")?;
    anyhow::ensure!(
        Sha256::digest(&bytes)[..] == hash,
        "Function detail digest mismatch"
    );
    serde_json::from_slice(&bytes).context("Could not decode stored function detail")
}

pub fn read_flow(db: &Connection, digest: &str) -> Result<StoredFunctionFlow> {
    let mut flow = decode_flow(db, digest)?;
    source_lines::repair_control_lines(&mut flow);
    listing::repair_trap_blocks(&mut flow);
    Ok(flow)
}

#[derive(Clone, Copy, Default)]
pub struct Formats {
    pub cfg: bool,
    pub cfg_partial: bool,
    pub source: Option<&'static str>,
    pub unreadable: bool,
}

impl Formats {
    pub fn inspect(db: &Connection, digest: &str, start: &str, end: &str) -> Self {
        match decode_flow(db, digest) {
            Ok(mut flow) => {
                listing::repair_trap_blocks(&mut flow);
                Self {
                    cfg: has_cfg(&flow),
                    cfg_partial: flow.cfg_closed == Some(false)
                        || normalized_edges(&flow, start, end).1 == Some(false),
                    source: source_text(&flow).map(|s| s.kind),
                    unreadable: false,
                }
            }
            Err(_) => Self {
                unreadable: true,
                ..Self::default()
            },
        }
    }
}

pub fn has_cfg(flow: &StoredFunctionFlow) -> bool {
    !flow.blocks.is_empty() || !flow.edges.is_empty()
}

struct SourceText<'a> {
    kind: &'static str,
    mode: &'a str,
    code: &'a str,
    line_map: &'a [Value],
}

fn source_text(flow: &StoredFunctionFlow) -> Option<SourceText<'_>> {
    let choices = [
        (
            "rust_like",
            &flow.rust_like_text,
            flow.rust_like_mode.as_deref(),
            flow.rust_like_line_map.as_slice(),
        ),
        (
            "pseudocode",
            &flow.pseudocode_text,
            flow.pseudocode_mode.as_deref(),
            flow.pseudocode_line_map.as_slice(),
        ),
        (
            "disassembly",
            &flow.disassembly_text,
            Some("machine_listing"),
            &[][..],
        ),
    ];
    choices
        .into_iter()
        .find_map(|(kind, text, mode, line_map)| {
            let code = text.as_deref().filter(|s| !s.is_empty())?;
            let mode = mode.unwrap_or(kind);
            let kind = if mode == "machine_listing" {
                "disassembly"
            } else {
                kind
            };
            Some(SourceText {
                kind,
                mode,
                code,
                line_map,
            })
        })
}

pub fn source_payload(flow: &StoredFunctionFlow) -> Option<Value> {
    source_text(flow).map(|s| {
        json!({
            "code": s.code, "mode": s.mode, "line_map": s.line_map, "literals": flow.literals
        })
    })
}

#[derive(Serialize)]
pub struct CfgEdgeView<'a> {
    source: &'a str,
    target: Option<&'a str>,
    kind: &'a str,
    status: &'a str,
    target_scope: Option<&'static str>,
    in_cycle: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    derived_from: Option<&'static str>,
}

/// Reconcile older v13 edges against the function's half-open address range at read time.
pub fn cfg_edges<'a>(
    flow: &'a StoredFunctionFlow,
    start: &str,
    end: &str,
) -> (Vec<CfgEdgeView<'a>>, Option<bool>) {
    let (mut edges, closed) = normalized_edges(flow, start, end);
    cycles::mark_cycles(&flow.blocks, &mut edges);
    (edges, closed)
}

fn normalized_edges<'a>(
    flow: &'a StoredFunctionFlow,
    start: &str,
    end: &str,
) -> (Vec<CfgEdgeView<'a>>, Option<bool>) {
    let bounds = parse_hex_addr(start)
        .zip(parse_hex_addr(end))
        .filter(|(a, b)| a < b);
    let starts: HashMap<_, _> = flow
        .blocks
        .iter()
        .filter_map(|b| Some((parse_hex_addr(&b.start)?, b.start.as_str())))
        .collect();
    let mut closed = flow.cfg_closed;
    let mut edges = Vec::with_capacity(flow.edges.len());
    let mut connect = |source: &'a str,
                       target: Option<&'a str>,
                       kind: &'a str,
                       saved: &'a str,
                       in_cycle,
                       derived_from| {
        let pc = target.and_then(parse_hex_addr);
        let internal = pc.zip(bounds).map(|(pc, (lo, hi))| (lo..hi).contains(&pc));
        let block = pc.and_then(|pc| starts.get(&pc).copied());
        let status = match (saved, internal, block) {
            ("unresolved", _, _) => "unresolved",
            (_, _, _) if pc.is_none() => "unresolved",
            (_, Some(true), None) => "unresolved",
            ("external", Some(true), Some(_)) => "resolved",
            (_, Some(false), _) if kind != "tail_call" => "external",
            ("resolved", None, None) if kind != "tail_call" => "unresolved",
            _ => saved,
        };
        if status == "unresolved" {
            closed = Some(false);
        }
        let source = parse_hex_addr(source)
            .and_then(|pc| starts.get(&pc).copied())
            .unwrap_or(source);
        edges.push(CfgEdgeView {
            source,
            target: block.or(target),
            kind,
            status,
            in_cycle,
            derived_from,
            target_scope: internal.map(|inside| if inside { "internal" } else { "external" }),
        });
    };
    let mut continuations = HashSet::new();
    for e in &flow.edges {
        connect(
            &e.source,
            e.target.as_deref(),
            &e.kind,
            &e.status,
            e.in_cycle,
            None,
        );
        if matches!(e.kind.as_str(), "branch_false" | "fallthrough") {
            continuations.insert((parse_hex_addr(&e.source), e.kind.as_str()));
        }
    }
    if let Some((lo, hi)) = bounds {
        for b in &flow.blocks {
            let Some((from, next)) = parse_hex_addr(&b.start).zip(parse_hex_addr(&b.end)) else {
                continue;
            };
            if from < lo || from >= next || next > hi {
                continue;
            }
            let kind = match b.terminator.as_str() {
                "conditional_jump" => "branch_false",
                "fallthrough" => "fallthrough",
                _ => continue,
            };
            if !continuations.contains(&(Some(from), kind)) {
                connect(
                    &b.start,
                    Some(&b.end),
                    kind,
                    "resolved",
                    false,
                    Some("block_end"),
                );
            }
        }
    }
    (edges, closed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_edges_use_the_function_boundary_and_preserve_unresolved_targets() {
        let mut flow = StoredFunctionFlow::default();
        flow.cfg_closed = Some(true);
        flow.blocks = serde_json::from_value(json!([
            {"start":"0x1000","end":"0x1002","instructions":1,"terminator":"conditional_jump"},
            {"start":"0x1002","end":"0x1006","instructions":1,"terminator":"fallthrough"}
        ]))
        .unwrap();
        flow.edges = serde_json::from_value(json!([
            {"source":"0x1000","target":"0x1003","kind":"branch_true","status":"external"},
            {"source":"0x1000","target":"0x1002","kind":"branch_false","status":"resolved"}
        ]))
        .unwrap();
        let (edges, closed) = cfg_edges(&flow, "0x1000", "0x1008");
        assert_eq!(closed, Some(false));
        assert_eq!(edges.len(), 3);
        assert_eq!(
            (edges[0].status, edges[0].target_scope),
            ("unresolved", Some("internal"))
        );
        assert_eq!(edges[1].status, "resolved");
        assert_eq!(
            (edges[2].kind, edges[2].target, edges[2].status),
            ("fallthrough", Some("0x1006"), "unresolved")
        );
        assert_eq!(edges[2].derived_from, Some("block_end"));
        assert_eq!(flow.edges.len(), 2);

        flow.edges[0].target = Some("0x1006".into());
        let (edges, closed) = cfg_edges(&flow, "0x1000", "0x1006");
        assert_eq!(
            (edges[0].status, edges[0].target_scope),
            ("external", Some("external"))
        );
        assert_eq!(edges.len(), 3);
        assert_eq!(
            (edges[2].kind, edges[2].status),
            ("fallthrough", "external")
        );
        assert_eq!(closed, Some(true));
    }

    #[test]
    fn legacy_traps_split_only_complete_instructions_and_rebase_successors() {
        let mut flow = StoredFunctionFlow::default();
        flow.disassembly_text =
            Some("0x1000: 90 nop\n0x1001: cc int3\n0x1002: f4 hlt\n0x1003: ebfb jmp 0x1000".into());
        flow.blocks = serde_json::from_value(json!([
            {"start":"0x1000","end":"0x1005","instructions":4,"terminator":"jump","terminator_pc":"0x1003"}
        ])).unwrap();
        flow.edges = serde_json::from_value(json!([
            {"source":"0x1000","target":"0x1000","kind":"jump","status":"resolved","in_cycle":true}
        ]))
        .unwrap();
        listing::repair_trap_blocks(&mut flow);
        listing::repair_trap_blocks(&mut flow);
        let blocks: Vec<_> = flow
            .blocks
            .iter()
            .map(|b| {
                (
                    b.start.as_str(),
                    b.end.as_str(),
                    b.terminator.as_str(),
                    b.instructions,
                )
            })
            .collect();
        assert_eq!(
            blocks,
            [
                ("0x1000", "0x1002", "trap", 2),
                ("0x1002", "0x1003", "trap", 1),
                ("0x1003", "0x1005", "jump", 1)
            ]
        );
        let (edges, _) = cfg_edges(&flow, "0x1000", "0x1005");
        assert_eq!(edges.len(), 1);
        assert_eq!(edges[0].source, "0x1003");
        assert!(!edges[0].in_cycle);

        flow.blocks.truncate(1);
        flow.blocks[0].terminator = "fallthrough".into();
        flow.disassembly_text = Some("0x1001: cc int3".into());
        listing::repair_trap_blocks(&mut flow);
        assert_eq!(flow.blocks[0].terminator, "fallthrough");
    }

    #[test]
    fn legacy_jump_line_follows_the_jump_after_a_trap_split() {
        let mut flow = StoredFunctionFlow::default();
        flow.pseudocode_mode = Some("structured".into());
        flow.pseudocode_text = Some("loc_1000:\ngoto loc_1000;\ngoto loc_1010;".into());
        flow.pseudocode_line_map = (1..=3)
            .map(|line| json!({"line":line,"pcs":["0x1000"]}))
            .collect();
        flow.blocks = serde_json::from_value(json!([
            {"start":"0x1000","end":"0x1003","instructions":2,"terminator":"jump","terminator_pc":"0x1001"}
        ])).unwrap();
        flow.edges = serde_json::from_value(json!([
            {"source":"0x1000","target":"0x1000","kind":"jump","status":"resolved"}
        ]))
        .unwrap();
        flow.disassembly_text = Some("0x1000: f4 hlt\n0x1001: ebfd jmp 0x1000".into());
        source_lines::repair_control_lines(&mut flow);
        listing::repair_trap_blocks(&mut flow);
        assert_eq!(flow.pseudocode_line_map[0]["pcs"], json!(["0x1000"]));
        assert_eq!(
            flow.pseudocode_line_map[1]["pcs"],
            json!([flow.blocks[1].start])
        );
        assert_eq!(flow.pseudocode_line_map[2]["pcs"], json!(["0x1000"]));
    }

    #[test]
    fn cycle_membership_excludes_loop_entries_and_unresolved_edges() {
        let mut flow = StoredFunctionFlow::default();
        for pc in 0..4 {
            flow.blocks.push(serde_json::from_value(json!({"start":format!("0x{pc:x}"),"end":format!("0x{:x}", pc+1),"instructions":1,"terminator":"jump"})).unwrap());
        }
        for (source, target, status) in [
            (0, 1, "resolved"),
            (1, 2, "resolved"),
            (2, 1, "resolved"),
            (2, 3, "resolved"),
            (3, 3, "resolved"),
            (3, 2, "unresolved"),
        ] {
            flow.edges.push(serde_json::from_value(json!({"source":format!("0x{source:x}"),"target":format!("0x{target:x}"),"kind":"jump","status":status})).unwrap());
        }
        let (edges, _) = cfg_edges(&flow, "0x0", "0x4");
        assert_eq!(
            edges.iter().map(|e| e.in_cycle).collect::<Vec<_>>(),
            [false, true, true, false, true, false]
        );
    }

    #[test]
    fn source_only_details_and_unreadable_details_have_distinct_formats() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE content_blobs(sha256 BLOB PRIMARY KEY, encoding TEXT, raw_length INTEGER, data BLOB)").unwrap();
        let store = |bytes: &[u8]| {
            let hash = Sha256::digest(bytes);
            db.execute(
                "INSERT INTO content_blobs VALUES (?1, 'raw', ?2, ?3)",
                rusqlite::params![&hash[..], bytes.len(), bytes],
            )
            .unwrap();
            hex::encode(hash)
        };
        let flow = StoredFunctionFlow {
            pseudocode_text: Some("return;".into()),
            ..Default::default()
        };
        let valid = store(&serde_json::to_vec(&flow).unwrap());
        let formats = Formats::inspect(&db, &valid, "0x10", "0x20");
        assert!(!formats.cfg && !formats.unreadable);
        assert_eq!(formats.source, Some("pseudocode"));
        let broken = store(b"invalid stored JSON");
        let mismatched = "01".repeat(32);
        db.execute("INSERT INTO content_blobs SELECT ?1, encoding, raw_length, data FROM content_blobs WHERE sha256=?2",
            rusqlite::params![hex::decode(&mismatched).unwrap(),hex::decode(valid).unwrap()]).unwrap();
        for digest in [broken, "00".repeat(32), mismatched] {
            assert!(Formats::inspect(&db, &digest, "0x10", "0x20").unreadable);
            assert!(read_flow(&db, &digest).is_err());
        }
    }
}
