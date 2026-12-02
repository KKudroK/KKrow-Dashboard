use crate::{
    config::{CfgStartupLink, Config},
    ioc_reader, network,
    repository::{self, Catalog},
    routes::{case_response, response_body, Filters, Operation},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

pub const MARKER: &str = "<!-- dashboard-bootstrap -->";
const SCRIPT_OPEN: &str = r#"<script id="dashboard-bootstrap" type="application/json">"#;

#[derive(Serialize)]
struct PreparedResponse {
    path: String,
    filters: Filters,
    data: Value,
}

pub fn prepare(config: &Config) -> Option<String> {
    let catalog = match Catalog::open(config) {
        Ok(catalog) => catalog,
        Err(error) => {
            eprintln!("Dashboard startup could not open the result: {error:#}");
            return None;
        }
    };
    let mut responses = Vec::new();
    let nodes = read(
        &mut responses,
        &catalog,
        "/case",
        Filters::default(),
        None,
        repository::case,
    )?["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|node| node["id"].as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    prepare_workloads(&mut responses, &catalog, &nodes);
    prepare_cfg(&mut responses, &catalog, &CfgStartupLink::default());
    let processes = prepare_cfg_targets(&mut responses, &catalog);
    for link in &config.preload_cfg {
        prepare_cfg(&mut responses, &catalog, link);
    }
    prepare_network(&mut responses, &catalog, &nodes, &processes);
    prepare_indicators(&mut responses, &catalog);

    Some(
        json!({
            "prepared_at_ms": chrono::Utc::now().timestamp_millis(),
            "responses": responses
        })
        .to_string(),
    )
}

fn read<'a>(
    responses: &'a mut Vec<PreparedResponse>,
    catalog: &Catalog,
    path: impl Into<String>,
    filters: Filters,
    id: Option<&str>,
    operation: Operation,
) -> Option<&'a Value> {
    let path = path.into();
    if let Some(index) = responses
        .iter()
        .position(|entry| entry.path == path && entry.filters == filters)
    {
        return Some(&responses[index].data);
    }
    match case_response(catalog, &filters, id, operation).and_then(|data| {
        response_body(&data)?;
        Ok(data)
    }) {
        Ok(data) => {
            responses.push(PreparedResponse {
                path,
                filters,
                data,
            });
            responses.last().map(|entry| &entry.data)
        }
        Err(error) => {
            eprintln!("Dashboard startup could not prepare {path}: {error:?}");
            None
        }
    }
}

// Match the page size and page number handling in the live views.
fn page_at(page: Option<usize>) -> Filters {
    let page = page
        .filter(|number| (1..=1_000_000).contains(number))
        .unwrap_or(1);
    Filters {
        limit: Some(40),
        offset: Some((page - 1) * 40),
        ..Filters::default()
    }
}

fn items(data: &Value) -> &[Value] {
    data["items"].as_array().map_or(&[], Vec::as_slice)
}

fn item_ids(data: &Value, key: &str) -> Vec<String> {
    items(data)
        .iter()
        .filter_map(|item| item[key].as_str().map(str::to_owned))
        .collect()
}

fn prepare_workloads(responses: &mut Vec<PreparedResponse>, catalog: &Catalog, nodes: &[String]) {
    for node in std::iter::once(None).chain(nodes.iter().cloned().map(Some)) {
        read(
            responses,
            catalog,
            "/workloads",
            Filters {
                node,
                ..page_at(None)
            },
            None,
            repository::workloads,
        );
    }
}

fn prepare_cfg_targets(responses: &mut Vec<PreparedResponse>, catalog: &Catalog) -> Vec<String> {
    let (units, processes) = match (catalog.code_units(), catalog.processes()) {
        (Ok(units), Ok(processes)) => (units, processes),
        (Err(error), _) | (_, Err(error)) => {
            eprintln!("Dashboard startup could not list CFG targets: {error:#}");
            return Vec::new();
        }
    };
    let mut entries = HashMap::<String, Vec<String>>::new();
    for unit in units {
        if unit.representations.iter().any(|kind| {
            kind.starts_with("control_flow:")
                || kind.starts_with("pseudocode:")
                || kind.starts_with("rust_like:")
        }) {
            let functions = entries.entry(repository::code_target_id(unit)).or_default();
            if matches!(unit.name.as_str(), "main" | "main.main") {
                functions.push(repository::function_id(catalog, unit));
            }
        }
    }
    let mut prepared_processes = Vec::new();
    for process in processes {
        let Some(target) = &process.target_id else {
            continue;
        };
        let Some(functions) = entries.get(target) else {
            continue;
        };
        let process_id = catalog.process_id(process);
        let mut link = CfgStartupLink {
            process_id: Some(process_id.clone()),
            target_id: Some(target.clone()),
            ..CfgStartupLink::default()
        };
        prepare_cfg(responses, catalog, &link);
        link.pseudocode = true;
        prepare_cfg(responses, catalog, &link);
        for id in functions {
            prepare_function(responses, catalog, id, Some(target));
        }
        prepared_processes.push(process_id);
    }
    prepared_processes
}

fn prepare_cfg(responses: &mut Vec<PreparedResponse>, catalog: &Catalog, link: &CfgStartupLink) {
    let default_target = read(
        responses,
        catalog,
        "/processes",
        Filters {
            has_target: Some(true),
            view: (!link.pseudocode).then(|| "cfg".to_owned()),
            ..page_at(link.target_page)
        },
        None,
        repository::processes,
    )
    .and_then(|data| {
        let targets = items(data);
        targets.iter()
            .find(|row| row[if link.pseudocode { "code_units" } else { "cfg_units" }]
                .as_u64().unwrap_or(0) > 0)
            .and_then(|row| row["target_id"].as_str().map(str::to_owned))
    });
    let process_target = link.process_id.as_deref().and_then(|id| {
        read(
            responses,
            catalog,
            format!("/processes/{id}"),
            Filters::default(),
            Some(id),
            repository::process,
        )
        .and_then(|data| data["target_id"].as_str().map(str::to_owned))
    });
    if link.process_id.is_some()
        && (process_target.is_none()
            || link
                .target_id
                .as_ref()
                .is_some_and(|target| Some(target) != process_target.as_ref()))
    {
        return;
    }
    let function_only = link
        .function_id
        .as_deref()
        .filter(|_| link.target_id.is_none() && link.process_id.is_none());
    let target = match function_only {
        Some(id) => prepare_function(responses, catalog, id, None),
        None => link.target_id.clone().or(process_target).or(default_target),
    };
    let Some(target) = target else { return };
    let representation = if link.pseudocode {
        "pseudocode:"
    } else {
        "control_flow:"
    };
    let default_function = read(
        responses,
        catalog,
        "/functions",
        Filters {
            target_id: Some(target.clone()),
            view: Some(if link.pseudocode { "pseudocode" } else { "cfg" }.to_owned()),
            ..page_at(link.page)
        },
        None,
        repository::functions,
    )
    .and_then(|data| {
        let functions = items(data);
        functions
            .iter()
            .find(|row| {
                row["representations"]
                    .as_array()
                    .is_some_and(|representations| {
                        representations
                            .iter()
                            .filter_map(Value::as_str)
                            .any(|kind| {
                                kind.starts_with(representation)
                                    || (link.pseudocode && kind.starts_with("rust_like:"))
                            })
                    })
            })
            .or_else(|| functions.first())
            .and_then(|row| row["id"].as_str().map(str::to_owned))
    });
    if function_only.is_none() {
        if let Some(id) = link.function_id.as_deref().or(default_function.as_deref()) {
            prepare_function(responses, catalog, id, Some(&target));
        }
    }
}

fn prepare_function(
    responses: &mut Vec<PreparedResponse>,
    catalog: &Catalog,
    id: &str,
    target: Option<&str>,
) -> Option<String> {
    let path = format!("/functions/{id}");
    ["cfg", "pseudocode"]
        .into_iter()
        .filter_map(|view| {
            let data = read(
                responses,
                catalog,
                &path,
                Filters {
                    view: Some(view.into()),
                    target_id: target.map(str::to_owned),
                    ..Filters::default()
                },
                Some(id),
                repository::function,
            )?;
            data["target_id"].as_str().map(str::to_owned)
        })
        .last()
}

fn prepare_network(
    responses: &mut Vec<PreparedResponse>,
    catalog: &Catalog,
    nodes: &[String],
    processes: &[String],
) {
    let peers = prepare_network_overview(responses, catalog, Filters::default());
    for node in nodes {
        prepare_network_overview(
            responses,
            catalog,
            Filters {
                node: Some(node.clone()),
                ..Filters::default()
            },
        );
    }
    for process_id in processes {
        prepare_network_overview(
            responses,
            catalog,
            Filters {
                process_id: Some(process_id.clone()),
                ..Filters::default()
            },
        );
    }
    for scope in ["cluster", "external_candidate", "loop", "unknown"] {
        read(
            responses,
            catalog,
            "/network/peers",
            Filters {
                limit: Some(5),
                offset: Some(0),
                scope: Some(scope.into()),
                ..Filters::default()
            },
            None,
            network::peers,
        );
    }
    for peer_id in peers {
        read(
            responses,
            catalog,
            "/network/evidence",
            Filters {
                limit: Some(8),
                offset: Some(0),
                kind: Some("socket".into()),
                peer_id: Some(peer_id),
                ..Filters::default()
            },
            None,
            network::evidence,
        );
    }
    read(
        responses,
        catalog,
        "/network/tcp-queues",
        Filters {
            limit: Some(8),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        network::tcp_queues,
    );
    for (kind, scope) in [
        ("socket", None),
        ("timewait", None),
        ("conntrack", None),
        ("socket", Some("external_candidate")),
        ("conntrack", Some("external_candidate")),
        ("arp", None),
        ("session", None),
        ("control_socket", None),
        ("pod_relation", None),
    ] {
        let evidence = read(
            responses,
            catalog,
            "/network/evidence",
            Filters {
                limit: Some(8),
                offset: Some(0),
                kind: Some(kind.into()),
                scope: scope.map(str::to_owned),
                protocol: (kind == "socket" && scope.is_none()).then(|| "tcp".into()),
                ..Filters::default()
            },
            None,
            network::evidence,
        )
        .and_then(|data| items(data).first())
        .and_then(|row| row["evidence_id"].as_str().map(str::to_owned));
        if let Some(id) = evidence {
            read(
                responses,
                catalog,
                format!("/network/evidence/{id}"),
                Filters::default(),
                Some(&id),
                network::evidence,
            );
            if kind == "socket" {
                read(
                    responses,
                    catalog,
                    "/network/tcp-queues",
                    Filters {
                        limit: Some(8),
                        offset: Some(0),
                        scope: scope.map(str::to_owned),
                        socket_evidence_id: Some(id),
                        ..Filters::default()
                    },
                    None,
                    network::tcp_queues,
                );
            }
        }
    }
}

fn prepare_network_overview(
    responses: &mut Vec<PreparedResponse>,
    catalog: &Catalog,
    filters: Filters,
) -> Vec<String> {
    read(
        responses,
        catalog,
        "/network/summary",
        filters.clone(),
        None,
        network::summary,
    );
    read(
        responses,
        catalog,
        "/network/peers",
        Filters {
            limit: Some(5),
            offset: Some(0),
            ..filters
        },
        None,
        network::peers,
    )
    .map_or_else(Vec::new, |data| item_ids(data, "peer_id"))
}

fn prepare_indicators(responses: &mut Vec<PreparedResponse>, catalog: &Catalog) {
    read(
        responses,
        catalog,
        "/indicators",
        Filters {
            view: Some("activity".into()),
            ..page_at(None)
        },
        None,
        ioc_reader::indicators,
    );
    read(
        responses,
        catalog,
        "/indicators",
        Filters {
            limit: Some(1),
            ..Filters::default()
        },
        None,
        ioc_reader::indicators,
    );
    for kind in [None, Some("ip"), Some("domain")] {
        let indicators = read(
            responses,
            catalog,
            "/indicators",
            Filters {
                view: Some("list".into()),
                kind: kind.map(str::to_owned),
                ..page_at(None)
            },
            None,
            ioc_reader::indicators,
        )
        .map_or_else(Vec::new, |data| item_ids(data, "id"));
        for id in indicators {
            read(
                responses,
                catalog,
                format!("/indicators/{id}"),
                Filters::default(),
                Some(&id),
                ioc_reader::indicators,
            );
        }
    }
}

pub fn startup_script(data: &str) -> String {
    // Dump-derived text can contain HTML delimiters. Keep it inert in the script element.
    let json = data.replace('<', "\\u003c");
    format!("{SCRIPT_OPEN}{json}</script>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_text_stays_inside_the_data_element() {
        let data = json!({"name": "</script><div>"});
        let html = startup_script(&data.to_string());
        let body = html
            .strip_prefix(SCRIPT_OPEN)
            .unwrap()
            .strip_suffix("</script>")
            .unwrap();
        assert!(!body.contains('<'));
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), data);
    }
}
