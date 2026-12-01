//! Bounded views of evidence already published in the selected analysis.db.
mod proof;
pub(crate) mod provenance;

use crate::{
    repository::{self, Catalog},
    routes::{ApiError, ApiResult, Filters},
};
use rrudrok_storage::reader::DbCapabilities;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Section {
    Resources,
    Filters,
    Threads,
    Stacks,
}

struct Query {
    from: &'static str,
    data: &'static str,
    key: &'static str,
    extra: &'static str,
    table: &'static str,
}

impl Section {
    fn query(self) -> Query {
        match self {
            Self::Resources => Query{
                table:"memory_resource_files",
                from:"FROM memory_resource_files f JOIN kernel_fds k ON k.id=f.fd_row_id
                      JOIN processes p ON p.process_key=k.process_key AND p.process_key=k.observed_process_key
                      JOIN memory_sources s ON s.input_id=f.input_id AND s.target_id=p.target_id",
                key:"CASE f.status WHEN 'typed_private_data' THEN 0 ELSE 1 END,f.fd_row_id", extra:"(?3 IS NULL OR f.fd_number=?3) AND ?4 IS NULL",
                data:"json_object('fd_row_id',f.fd_row_id,'input_id',f.input_id,'fd',f.fd_number,'path',k.path,
                    'file_address',k.file_address,'file_key',f.file_key,'target_type',f.target_type,'target_address',f.target_address,
                    'f_op_symbol',f.f_op_symbol,'status',f.status,'kind',k.kind)"
            },
            Self::Filters => Query{
                table:"kernel_field_reads",
                from:"FROM kernel_field_reads s
                      LEFT JOIN kernel_field_reads a ON a.owner_type='sk_filter' AND a.owner_address=s.target_address
                        AND a.member='prog' AND s.target_type='sk_filter'
                      LEFT JOIN kernel_field_reads l ON l.owner_type='bpf_prog' AND l.owner_address=a.target_address
                        AND l.member='len' AND a.target_type='bpf_prog'
                      LEFT JOIN kernel_fds k ON k.sk_address='0x'||s.owner_address AND k.observed_process_key=k.process_key
                      LEFT JOIN processes p ON p.process_key=k.process_key",
                key:"s.owner_address,k.id", extra:"s.owner_type='sock' AND s.member='sk_filter' AND s.status='observed'
                    AND s.target_address IS NOT NULL AND s.target_address<>'0000000000000000'
                    AND (?3 IS NULL OR k.fd=?3) AND ?4 IS NULL",
                data:"json_object('fd_row_id',k.id,'fd',k.fd,'file_address',k.file_address,'socket_address','0x'||s.owner_address,
                    'family',(SELECT u.family FROM kernel_sockets u WHERE u.sock_address='0x'||s.owner_address LIMIT 1),
                    'filter_address','0x'||s.target_address,'declared_filter_type',s.target_type,
                    'program_address','0x'||a.target_address,'declared_program_type',a.target_type,'program_length',
                    CASE WHEN l.status='observed' AND l.value_text IS NOT NULL THEN CAST(l.value_text AS INTEGER) END,
                    'status',CASE WHEN l.status='observed' THEN 'observed' ELSE 'partial' END)"
            },
            Self::Threads => Query{
                table:"elf_thread_positions",
                from:"FROM elf_thread_positions t JOIN elf_notes n USING(note_id) JOIN memory_sources s USING(input_id)
                      LEFT JOIN processes p ON p.target_id=s.target_id AND p.core_input_id=s.input_id",
                key:"n.input_id,t.tid,t.note_id",extra:"?3 IS NULL AND ?4 IS NULL",
                data:"json_object('note_id',t.note_id,'input_id',n.input_id,'tid',t.tid,
                    'instruction_address','0x'||lower(hex(t.instruction_va)),'stack_address','0x'||lower(hex(t.stack_va)))"
            },
            Self::Stacks => Query{
                table:"goroutines",
                from:"FROM goroutines g JOIN memory_sources s ON s.target_id=g.target_id
                      LEFT JOIN processes p ON p.target_id=s.target_id AND p.core_input_id=s.input_id",
                key:"g.target_id,g.id",extra:"?3 IS NULL AND (?4 IS NULL OR g.goid=?4)",
                data:"json_object('input_id',s.input_id,'goroutine_id',g.goid,'status',g.status_label,'wait_reason',g.waitreason,
                    'top_function',g.top_func_name,'top_pc',g.top_pc,'stack_low',g.stack_lo,'stack_high',g.stack_hi,
                    'frame_count',g.frame_count,'locator',g.json_pointer,'target',g.target_id)"
            },
        }
    }
}

struct Node<'a> {
    id: String,
    name: String,
    db: &'a Connection,
    caps: &'a DbCapabilities,
    merged: bool,
}

fn nodes<'a>(c: &'a Catalog<'_>, f: &Filters) -> Result<Vec<Node<'a>>, ApiError> {
    let mut nodes = Vec::new();
    if c.reader.sub_nodes.is_empty() {
        let name: String = c.reader.conn.query_row(
            "SELECT coalesce(node_name,'') FROM analysis_runs LIMIT 1",
            [],
            |r| r.get(0),
        )?;
        nodes.push(Node {
            id: c.node_id(&name).to_string(),
            name,
            db: &c.reader.conn,
            caps: &c.reader.caps,
            merged: false,
        });
    } else {
        for n in &c.reader.sub_nodes {
            nodes.push(Node {
                id: n.node_id.clone(),
                name: n.node_name.clone(),
                db: &n.conn,
                caps: &n.caps,
                merged: true,
            });
        }
    }
    nodes.retain(|n| {
        f.node
            .as_ref()
            .is_none_or(|id| id == &n.id || id == &n.name)
    });
    if nodes.is_empty() && f.node.is_some() {
        return Err(ApiError::Missing);
    }
    nodes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(nodes)
}

struct Selection<'a> {
    nodes: Vec<Node<'a>>,
    process_key: Option<String>,
}
fn selection<'a>(c: &'a Catalog<'_>, f: &Filters) -> Result<Selection<'a>, ApiError> {
    let mut nodes = nodes(c, f)?;
    let mut process_key = None;
    if let Some(id) = &f.process_id {
        let p = repository::find_process(c, id)?;
        nodes.retain(|n| c.node_id(&p.node_name) == n.id);
        let n = nodes.first().ok_or(ApiError::Missing)?;
        process_key = Some(if n.merged {
            p.process_key
                .strip_prefix(&format!("{}:", n.id))
                .unwrap_or(&p.process_key)
                .to_string()
        } else {
            p.process_key
        });
    }
    Ok(Selection { nodes, process_key })
}

fn available(n: &Node, q: &Query) -> bool {
    n.caps.has_table("memory_sources") && n.caps.has_table(q.table)
}
fn availability(supported: usize, total: usize) -> &'static str {
    if supported == 0 && total != 0 {
        "unavailable"
    } else if supported < total {
        "partial"
    } else {
        "available"
    }
}
fn scope(q: &Query, f: &Filters, typed: Option<bool>) -> String {
    let linked = if q.table == "memory_resource_files" && f.go_linked == Some(true) {
        " AND EXISTS(SELECT 1 FROM memory_resource_objects b WHERE b.fd_row_id=f.fd_row_id)"
    } else {
        ""
    };
    let priority = match typed {
        Some(true) => " AND f.status='typed_private_data'",
        Some(false) => " AND f.status<>'typed_private_data'",
        None => "",
    };
    format!(
        "{} WHERE {} AND (?1 IS NULL OR p.pod_uid=?1) AND (?2 IS NULL OR p.process_key=?2){linked}{priority}",
        q.from, q.extra
    )
}
fn count(
    node: &Node,
    q: &Query,
    f: &Filters,
    process: Option<&str>,
    typed: Option<bool>,
) -> rusqlite::Result<usize> {
    node.db.query_row(
        &format!("SELECT count(*) {}", scope(q, f, typed)),
        params![f.pod_uid, process, f.fd, f.goroutine_id],
        |r| r.get(0),
    )
}

pub fn overview(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    let sel = selection(c, f)?;
    let mut counts = json!({"resources":0,"filters":0,"threads":0,"stacks":0});
    let mut summaries = Vec::new();
    let mut supported = 0;
    let mut slots = 0;
    for node in &sel.nodes {
        let mut n = 0;
        for (key, section) in [
            ("resources", Section::Resources),
            ("filters", Section::Filters),
            ("threads", Section::Threads),
            ("stacks", Section::Stacks),
        ] {
            slots += 1;
            let q = section.query();
            if available(node, &q) {
                let rows = count(node, &q, f, sel.process_key.as_deref(), None)?;
                counts[key] = json!(counts[key].as_u64().unwrap_or(0) + rows as u64);
                n += 1;
                supported += 1;
            }
        }
        summaries.push(json!({"id":node.id,"name":node.name,"status":availability(n,4)}));
    }
    Ok(json!({"status":availability(supported,slots),"counts":counts,"nodes":summaries}))
}

pub fn resources(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    list(c, f, Section::Resources)
}
pub fn filters(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    list(c, f, Section::Filters)
}
pub fn threads(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    list(c, f, Section::Threads)
}
pub fn stacks(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    list(c, f, Section::Stacks)
}

fn list(c: &Catalog, f: &Filters, section: Section) -> ApiResult {
    let sel = selection(c, f)?;
    let limit = f.limit.unwrap_or(20);
    if limit > 50
        || (f.fd.is_some() && !matches!(section, Section::Filters | Section::Resources))
        || (f.goroutine_id.is_some() && section != Section::Stacks)
        || (f.go_linked.is_some() && section != Section::Resources)
    {
        return Err(ApiError::Invalid);
    }
    let offset = f.offset.unwrap_or(0);
    let mut skip = offset;
    let mut items = Vec::new();
    let q = section.query();
    let mut total = 0;
    let supported_nodes: Vec<_> = sel
        .nodes
        .iter()
        .filter(|node| available(node, &q))
        .collect();
    // Across the entire catalog, display an observed Go object with known private data first.
    let priorities: &[Option<bool>] = if section == Section::Resources && f.go_linked == Some(true)
    {
        &[Some(true), Some(false)]
    } else {
        &[None]
    };
    for (typed, node) in priorities
        .iter()
        .flat_map(|p| supported_nodes.iter().map(move |n| (*p, *n)))
    {
        let n = count(node, &q, f, sel.process_key.as_deref(), typed)?;
        total += n;
        if skip >= n {
            skip -= n;
            continue;
        }
        if items.len() == limit {
            continue;
        }
        let sql = format!(
            "SELECT p.process_key,p.host_pid,p.comm,p.pod_uid,{} {} ORDER BY {} LIMIT ?5 OFFSET ?6",
            q.data,
            scope(&q, f, typed),
            q.key
        );
        let mut stmt = node.db.prepare(&sql)?;
        let mut rows = stmt.query(params![
            f.pod_uid,
            sel.process_key,
            f.fd,
            f.goroutine_id,
            limit - items.len(),
            skip
        ])?;
        skip = 0;
        while let Some(r) = rows.next()? {
            let local: Option<String> = r.get(0)?;
            let pk = local.map(|k| {
                if node.merged {
                    format!("{}:{k}", node.id)
                } else {
                    k
                }
            });
            let mut item: Value = serde_json::from_str(r.get_ref(4)?.as_str()?)?;
            item["node_id"] = json!(node.id);
            item["node_name"] = json!(node.name);
            item["process_id"] = json!(pk
                .as_ref()
                .map(|k| repository::id("process", (&node.id, k))));
            item["process_key"] = json!(pk);
            item["host_pid"] = json!(r.get::<_, Option<i64>>(1)?);
            item["comm"] = json!(r.get::<_, Option<String>>(2)?);
            item["pod_uid"] = json!(r.get::<_, Option<String>>(3)?);
            match section {
                Section::Resources => proof::resource(node.db, &mut item)?,
                Section::Filters => proof::filter(node.db, &mut item)?,
                Section::Threads => proof::thread(node.db, &mut item)?,
                Section::Stacks => proof::stack(node.db, &mut item)?,
            }
            items.push(item);
        }
    }
    Ok(
        json!({"status":availability(supported_nodes.len(),sel.nodes.len()),"total":total,"limit":limit,"offset":offset,"items":items}),
    )
}
