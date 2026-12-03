use crate::repository::scoped_target_id;
use rrudrok_storage_v13::{CodeUnitView, ProcessView};
use rusqlite::{params_from_iter, Connection, Params};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Priority {
    Entry,
    Call,
    EntryCallee,
    Application,
    ThreadPc,
}

// Keep exact call targets. A substring such as "open" in an unrelated symbol
// is insufficient evidence to include an otherwise anonymous function.
const CALL_TARGETS: &[&str] = &[
    "accept",
    "accept4",
    "bind",
    "connect",
    "listen",
    "recvfrom",
    "sendto",
    "socket",
    "net.Dial",
    "net.DialTimeout",
    "net.Listen",
    "net/http.Get",
    "net/http.Post",
    "net/http.ListenAndServe",
    "net/http.HandleFunc",
    "net/http.(*ServeMux).HandleFunc",
    "net/http.(*Client).Do",
    "net.(*Dialer).DialContext",
    "open",
    "open64",
    "openat",
    "openat64",
    "fopen",
    "fopen64",
    "os.Open",
    "os.OpenFile",
    "os.ReadFile",
    "os.WriteFile",
    "io/ioutil.ReadFile",
    "std::fs::read",
    "std::fs::write",
    "std::fs::read_to_string",
    "std::fs::File::open",
    "std::net::tcp::TcpStream::connect",
    "std::net::tcp::TcpListener::bind",
    "std::process::Command::spawn",
    "std::process::Command::output",
    "execve",
    "execveat",
    "execvp",
    "posix_spawn",
    "posix_spawnp",
    "system",
    "popen",
    "dlopen",
    "os/exec.Command",
    "os/exec.CommandContext",
    "os.StartProcess",
];

fn clean_path(path: &str) -> &str {
    path.strip_suffix(" (deleted)").unwrap_or(path)
}

fn executable_image<'a>(module: Option<&str>, executable: Option<&'a str>) -> Option<&'a str> {
    let module = clean_path(module?);
    let executable = clean_path(executable?);
    let basename = executable.rsplit('/').next()?;
    (!basename.is_empty() && (module == executable || module == basename)).then_some(basename)
}

fn rust_application_symbol(name: &str, image: &str) -> bool {
    // The reconstruction pipeline stores demangled names. A trait method
    // may begin with the qualified implementing type, e.g. <my_app::Server as ...>.
    let Some((root, _)) = name.trim_start_matches('<').split_once("::") else {
        return false;
    };
    root == image.replace('-', "_")
        && !matches!(
            root,
            "core" | "alloc" | "std" | "compiler_builtins" | "panic_unwind" | "panic_abort"
        )
        && !name.contains('{')
        && !name.contains("vtable.shim")
}

fn native_named_function(name: &str) -> bool {
    let anonymous = name
        .strip_prefix("sub_")
        .is_some_and(|suffix| !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_hexdigit()));
    !name.is_empty()
        && !anonymous
        && !name.starts_with("__")
        && !name.ends_with("@plt")
        && !name.starts_with("std::")
        && !name.contains("thunk to ")
        && !matches!(name, "_init" | "_fini" | "_start")
}

fn priority(
    unit: &CodeUnitView,
    image: Option<&str>,
    has_call: bool,
    entry_callee: bool,
    thread_pc: bool,
) -> Option<Priority> {
    let name = unit.name.as_str();
    let dialect = unit.dialect.as_deref();
    if name == "main"
        || (dialect == Some("go") && name == "main.main")
        || (dialect == Some("rust") && name.ends_with("::main"))
    {
        return Some(Priority::Entry);
    }
    if has_call {
        return Some(Priority::Call);
    }
    if let Some(image) = image {
        if entry_callee && matches!(dialect, Some("c" | "c++")) && native_named_function(name) {
            return Some(Priority::EntryCallee);
        }
        if dialect == Some("rust") && rust_application_symbol(name, image) {
            return Some(Priority::Application);
        }
        if thread_pc && matches!(dialect, Some("rust" | "c" | "c++")) {
            return Some(Priority::ThreadPc);
        }
    }
    if dialect == Some("go")
        && name.starts_with("main.")
        && name != "main.init"
        && !name.contains(".gowrap")
        && !name.contains(".deferwrap")
        && !name.ends_with("-fm")
    {
        return Some(Priority::Application);
    }
    None
}

pub struct FunctionFocus {
    ranks: HashMap<String, HashMap<String, Priority>>,
}

fn matched_units(
    db: &Connection,
    sql: &str,
    params: impl Params,
) -> anyhow::Result<HashSet<(String, String)>> {
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query(params)?;
    let mut ids = HashSet::new();
    while let Some(row) = rows.next()? {
        let target = scoped_target_id(row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?);
        ids.insert((target, row.get(2)?));
    }
    Ok(ids)
}

impl FunctionFocus {
    pub fn load(
        db: &Connection,
        units: &[CodeUnitView],
        processes: &[ProcessView],
    ) -> anyhow::Result<Self> {
        let placeholders = vec!["?"; CALL_TARGETS.len()].join(",");
        let callers = matched_units(db, &format!(
            "SELECT DISTINCT node_id, target_id, caller_unit_id FROM code_edges
             WHERE callee_name IS NOT NULL AND
               CASE WHEN instr(callee_name, '@') > 0 THEN substr(callee_name, 1, instr(callee_name, '@') - 1)
                    ELSE callee_name END IN ({placeholders})"
        ), params_from_iter(CALL_TARGETS))?;
        let entry_callees = matched_units(db,
            "SELECT DISTINCT e.node_id, e.target_id, e.callee_unit_id
             FROM code_units m JOIN code_edges e
               ON (e.node_id,e.target_id,e.caller_unit_id) = (m.node_id,m.target_id,m.unit_id)
             JOIN code_units u ON (u.node_id,u.target_id,u.unit_id) = (e.node_id,e.target_id,e.callee_unit_id)
             WHERE m.dialect IN ('c','c++') AND m.name = 'main' AND m.module_path = u.module_path
               AND e.edge_kind IN ('direct','tail_direct') AND u.detail_sha256 IS NOT NULL",
            [])?;
        let thread_pcs = matched_units(db,
            "SELECT DISTINCT u.node_id, u.target_id, u.unit_id
             FROM elf_threads t JOIN inputs i USING (node_id,input_id)
             JOIN code_units u ON (u.node_id,u.target_id,u.input_id) = (i.node_id,i.target_id,i.input_id)
             WHERE u.dialect IN ('c','c++','rust') AND u.detail_sha256 IS NOT NULL
               AND u.start_addr_be <= t.rip_be AND t.rip_be < u.end_addr_be",
            [])?;
        let executables: HashMap<_, _> = processes
            .iter()
            .filter_map(|p| {
                Some((
                    scoped_target_id(&p.node_id, p.target_id.as_deref()?),
                    p.exe_path.as_deref()?,
                ))
            })
            .collect();
        let mut ranks = HashMap::<String, HashMap<String, Priority>>::new();
        for unit in units.iter().filter(|unit| unit.detail_sha256.is_some()) {
            let key = (
                scoped_target_id(&unit.node_id, &unit.target_id),
                unit.unit_id.clone(),
            );
            let image = executable_image(
                unit.module_path.as_deref(),
                executables.get(&key.0).copied(),
            );
            if let Some(rank) = priority(
                unit,
                image,
                callers.contains(&key),
                entry_callees.contains(&key),
                thread_pcs.contains(&key),
            ) {
                ranks.entry(key.0).or_default().insert(key.1, rank);
            }
        }
        Ok(Self { ranks })
    }

    pub fn target_order(&self, target: &str) -> u8 {
        match self.ranks.get(target) {
            Some(ranks) if ranks.values().any(|rank| *rank != Priority::ThreadPc) => 0,
            Some(_) => 1,
            None => 2,
        }
    }

    pub fn select<'a>(&self, units: &[&'a CodeUnitView]) -> Vec<&'a CodeUnitView> {
        let mut selected: Vec<_> = units
            .iter()
            .copied()
            .filter_map(|unit| {
                let group = self
                    .ranks
                    .get(&scoped_target_id(&unit.node_id, &unit.target_id))?;
                Some((*group.get(&unit.unit_id)?, unit))
            })
            .collect();
        selected.sort_by(|(rank_a, a), (rank_b, b)| {
            (rank_a, &a.name, &a.unit_id).cmp(&(rank_b, &b.name, &b.unit_id))
        });
        selected.into_iter().map(|(_, unit)| unit).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_focus_matches_the_executables_crate_and_qualified_methods() {
        let image =
            executable_image(Some("orders-api"), Some("/srv/orders-api (deleted)")).unwrap();
        assert!(rust_application_symbol("orders_api::http::dispatch", image));
        assert!(rust_application_symbol(
            "<orders_api::Service as api::Route>::call",
            image
        ));
        for name in [
            "orders_api_client::send",
            "std::rt::lang_start",
            "core::ptr::drop_in_place",
            "orders_api::http::dispatch::{{closure}}",
        ] {
            assert!(!rust_application_symbol(name, image), "{name}");
        }
        assert!(!rust_application_symbol("std::io::read", "std"));
        assert_eq!(
            executable_image(Some("/lib/orders-api"), Some("/srv/orders-api")),
            None
        );
        assert_eq!(executable_image(Some("libc.so.6"), None), None);
    }

    #[test]
    fn native_main_callees_require_application_symbols() {
        for name in ["worker_loop", "Service::serve()", "sub_total"] {
            assert!(native_named_function(name), "{name}");
        }
        for name in [
            "sub_401000",
            "sub_ABCDEF",
            "__libc_start_main",
            "accept@plt",
            "std::vector<int>::size()",
            "non-virtual thunk to Handler::run()",
            "_init",
        ] {
            assert!(!native_named_function(name), "{name}");
        }
    }
}
