use crate::{
    config::{CfgStartupLink, Config},
    ioc_reader, memory, network, provenance,
    repository::{self, Catalog, SharedCatalogData},
    routes::{case_response, response_body, Filters, Operation, ResponseCache},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Instant};

pub const MARKER: &str = "<!-- dashboard-bootstrap -->";
const SCRIPT_OPEN: &str = r#"<script id="dashboard-bootstrap" type="application/json">"#;
const KAIROS_VERBS: [&str; 9] = [
    "start", "close", "clone", "open", "exec", "read", "write", "send", "receive",
];

#[derive(Serialize)]
struct PreparedResponse {
    path: String,
    filters: Filters,
    data: Value,
}

pub fn prepare(
    config: &Config,
    shared: &Arc<SharedCatalogData>,
    cache: &ResponseCache,
) -> Option<String> {
    let started = Instant::now();
    let catalog = match Catalog::open_shared(config, shared.clone()) {
        Ok(catalog) => catalog,
        Err(error) => {
            eprintln!("Dashboard startup could not open the result: {error:#}");
            return None;
        }
    };
    let mut responses = Vec::new();

    // 1. Case summary
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/case",
        "/case",
        Filters::default(),
        None,
        repository::case,
        true,
    )?;

    // 2. Workload Relation landing + memory summary
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/workloads",
        "/workloads",
        Filters {
            limit: Some(40),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        repository::workloads,
        true,
    );
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/memory/overview",
        "/memory/overview",
        Filters::default(),
        None,
        memory::overview,
        true,
    );
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/memory/resources",
        "/memory/resources",
        Filters {
            go_linked: Some(true),
            limit: Some(1),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        memory::resources,
        true,
    );

    // 3. Provenance Graph landing + all KAIROS 9 verbs & scope/KPI tabs
    let prov_default = precompute(
        &mut responses,
        cache,
        &catalog,
        "/provenance/graph",
        "/provenance/graph",
        Filters {
            provenance_scope: Some("focus".into()),
            limit: Some(80),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        provenance::graph,
        true,
    );
    let top_activity_ids: Vec<String> = prov_default
        .as_ref()
        .and_then(|d| d["edges"].as_array())
        .map(|edges| {
            edges
                .iter()
                .take(15)
                .filter_map(|e| e["activity_id"].as_i64().map(|id| id.to_string()))
                .collect()
        })
        .unwrap_or_default();
    for (idx, aid) in top_activity_ids.iter().enumerate() {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/provenance/activities/{id}",
            format!("/provenance/activities/{aid}"),
            Filters::default(),
            Some(aid.as_str()),
            provenance::activity_detail,
            idx == 0,
        );
    }
    for scope in ["all", "memory_only"] {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/provenance/graph",
            "/provenance/graph",
            Filters {
                provenance_scope: Some(scope.into()),
                limit: Some(80),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            provenance::graph,
            false,
        );
    }
    for verb in KAIROS_VERBS {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/provenance/graph",
            "/provenance/graph",
            Filters {
                provenance_scope: Some("focus".into()),
                verb: Some(verb.into()),
                limit: Some(80),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            provenance::graph,
            false,
        );
    }
    for (with_data, mem_only, state) in [
        (Some(true), None, None),
        (None, Some(true), None),
        (None, None, Some("residual")),
        (None, None, Some("retained")),
        (None, None, Some("in_progress")),
    ] {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/provenance/graph",
            "/provenance/graph",
            Filters {
                provenance_scope: Some("focus".into()),
                with_data_only: with_data,
                memory_only: mem_only,
                temporal_state: state.map(str::to_owned),
                limit: Some(80),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            provenance::graph,
            false,
        );
    }

    // 4. Network landing + external candidates + evidence tabs
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/network/summary",
        "/network/summary",
        Filters::default(),
        None,
        network::summary,
        true,
    );
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/network/peers",
        "/network/peers",
        Filters {
            limit: Some(5),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        network::peers,
        true,
    );
    let ext_peers = precompute(
        &mut responses,
        cache,
        &catalog,
        "/network/peers",
        "/network/peers",
        Filters {
            scope: Some("external_candidate".into()),
            limit: Some(5),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        network::peers,
        true,
    );
    for peer_id in ext_peers
        .as_ref()
        .map(items)
        .unwrap_or(&[])
        .iter()
        .take(5)
        .filter_map(|row| row["peer_id"].as_str().map(str::to_owned))
    {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/network/evidence",
            "/network/evidence",
            Filters {
                peer_id: Some(peer_id),
                limit: Some(8),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            network::evidence,
            false,
        );
    }
    for scope in ["cluster", "loop", "unknown"] {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/network/peers",
            "/network/peers",
            Filters {
                scope: Some(scope.into()),
                limit: Some(5),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            network::peers,
            false,
        );
    }
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/network/evidence",
        "/network/evidence",
        Filters {
            kind: Some("socket".into()),
            protocol: Some("tcp".into()),
            limit: Some(8),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        network::evidence,
        false,
    );
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/network/tcp-queues",
        "/network/tcp-queues",
        Filters {
            limit: Some(8),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        network::tcp_queues,
        false,
    );
    precompute(
        &mut responses,
        cache,
        &catalog,
        "/memory/filters",
        "/memory/filters",
        Filters {
            limit: Some(8),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        memory::filters,
        false,
    );

    // 5. Indicators landing + top 5 details
    let ind_list = precompute(
        &mut responses,
        cache,
        &catalog,
        "/indicators",
        "/indicators",
        Filters {
            view: Some("list".into()),
            limit: Some(40),
            offset: Some(0),
            ..Filters::default()
        },
        None,
        ioc_reader::indicators,
        true,
    );
    for (idx, ind_id) in ind_list
        .as_ref()
        .map(items)
        .unwrap_or(&[])
        .iter()
        .take(5)
        .filter_map(|row| row["id"].as_str().map(str::to_owned))
        .enumerate()
    {
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/indicators/{id}",
            format!("/indicators/{ind_id}"),
            Filters::default(),
            Some(ind_id.as_str()),
            ioc_reader::indicators,
            idx == 0,
        );
    }

    // 6. Per-node Workload / Memory views + Per-Pod Provenance views (server RAM cache only)
    for node in catalog.nodes() {
        let nid = node.node_id.clone();
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/workloads",
            "/workloads",
            Filters {
                node: Some(nid.clone()),
                limit: Some(40),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            repository::workloads,
            false,
        );
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/memory/overview",
            "/memory/overview",
            Filters {
                node: Some(nid.clone()),
                ..Filters::default()
            },
            None,
            memory::overview,
            false,
        );
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/memory/resources",
            "/memory/resources",
            Filters {
                node: Some(nid.clone()),
                go_linked: Some(true),
                limit: Some(1),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            memory::resources,
            false,
        );
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/network/summary",
            "/network/summary",
            Filters {
                node: Some(nid.clone()),
                ..Filters::default()
            },
            None,
            network::summary,
            false,
        );
        precompute(
            &mut responses,
            cache,
            &catalog,
            "/network/peers",
            "/network/peers",
            Filters {
                node: Some(nid),
                limit: Some(5),
                offset: Some(0),
                ..Filters::default()
            },
            None,
            network::peers,
            false,
        );
    }
    if let Some(pods_arr) = prov_default
        .as_ref()
        .and_then(|d| d["available_pods"].as_array())
    {
        for pod in pods_arr {
            if let Some(uid) = pod["pod_uid"].as_str() {
                precompute(
                    &mut responses,
                    cache,
                    &catalog,
                    "/provenance/graph",
                    "/provenance/graph",
                    Filters {
                        pod_uid: Some(uid.to_string()),
                        provenance_scope: Some("focus".into()),
                        limit: Some(80),
                        offset: Some(0),
                        ..Filters::default()
                    },
                    None,
                    provenance::graph,
                    false,
                );
            }
        }
    }

    // 7. CFG default target + all CFG targets' first function page + explicit --preload-cfg links
    prepare_cfg(&mut responses, cache, &catalog, &CfgStartupLink::default());
    for link in &config.preload_cfg {
        prepare_cfg(&mut responses, cache, &catalog, link);
    }

    println!(
        "Precomputed {} cached views ({} embedded) in {:.2}s",
        cache.len(),
        responses.len(),
        started.elapsed().as_secs_f64()
    );

    Some(startup_script(&json!({
        "prepared_at_ms": chrono::Utc::now().timestamp_millis(),
        "responses": responses
    })))
}

#[allow(clippy::too_many_arguments)]
fn precompute(
    responses: &mut Vec<PreparedResponse>,
    cache: &ResponseCache,
    catalog: &Catalog,
    route: &'static str,
    bootstrap_path: impl Into<String>,
    filters: Filters,
    id: Option<&str>,
    operation: Operation,
    embed_in_html: bool,
) -> Option<Value> {
    let bootstrap_path = bootstrap_path.into();
    if embed_in_html {
        if let Some(existing) = responses
            .iter()
            .find(|entry| entry.path == bootstrap_path && entry.filters == filters)
        {
            return Some(existing.data.clone());
        }
    }
    match case_response(catalog, &filters, id, operation).and_then(|data| {
        let body = response_body(&data)?;
        Ok((data, body))
    }) {
        Ok((data, body)) => {
            cache.put_precomputed(catalog.config, route, id, &filters, body);
            if embed_in_html {
                responses.push(PreparedResponse {
                    path: bootstrap_path,
                    filters,
                    data: data.clone(),
                });
            }
            Some(data)
        }
        Err(error) => {
            eprintln!("Dashboard startup could not prepare {bootstrap_path}: {error:?}");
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

fn prepare_cfg(
    responses: &mut Vec<PreparedResponse>,
    cache: &ResponseCache,
    catalog: &Catalog,
    link: &CfgStartupLink,
) {
    let default_target = precompute(
        responses,
        cache,
        catalog,
        "/processes",
        "/processes",
        Filters {
            has_target: Some(true),
            ..page_at(link.target_page)
        },
        None,
        repository::processes,
        true,
    )
    .and_then(|data| {
        let targets = items(&data);
        targets
            .iter()
            .find(|row| row["cfg_units"].as_u64().unwrap_or(0) > 0)
            .or_else(|| {
                targets
                    .iter()
                    .find(|row| row["code_units"].as_u64().unwrap_or(0) > 0)
            })
            .or_else(|| targets.first())
            .and_then(|row| row["target_id"].as_str().map(str::to_owned))
    });
    let process_target = link.process_id.as_deref().and_then(|id| {
        precompute(
            responses,
            cache,
            catalog,
            "/processes/{id}",
            format!("/processes/{id}"),
            Filters::default(),
            Some(id),
            repository::process,
            true,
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
        Some(id) => prepare_function(responses, cache, catalog, id, None),
        None => link.target_id.clone().or(process_target).or(default_target),
    };
    let Some(target) = target else { return };
    let representation = if link.pseudocode {
        "pseudocode:"
    } else {
        "control_flow:"
    };
    let default_function = precompute(
        responses,
        cache,
        catalog,
        "/functions",
        "/functions",
        Filters {
            target_id: Some(target.clone()),
            ..page_at(link.page)
        },
        None,
        repository::functions,
        true,
    )
    .and_then(|data| {
        let functions = items(&data);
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
            prepare_function(responses, cache, catalog, id, Some(&target));
        }
    }
}

fn prepare_function(
    responses: &mut Vec<PreparedResponse>,
    cache: &ResponseCache,
    catalog: &Catalog,
    id: &str,
    target: Option<&str>,
) -> Option<String> {
    let path = format!("/functions/{id}");
    ["cfg", "pseudocode"]
        .into_iter()
        .filter_map(|view| {
            let data = precompute(
                responses,
                cache,
                catalog,
                "/functions/{id}",
                &path,
                Filters {
                    view: Some(view.into()),
                    target_id: target.map(str::to_owned),
                    ..Filters::default()
                },
                Some(id),
                repository::function,
                true,
            )?;
            data["target_id"].as_str().map(str::to_owned)
        })
        .last()
}

fn startup_script(data: &Value) -> String {
    // Dump-derived text can contain HTML delimiters. Keep it inert in the script element.
    let json = data.to_string().replace('<', "\\u003c");
    format!("{SCRIPT_OPEN}{json}</script>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_text_stays_inside_the_data_element() {
        let data = json!({"name": "</script><div>"});
        let html = startup_script(&data);
        let body = html
            .strip_prefix(SCRIPT_OPEN)
            .unwrap()
            .strip_suffix("</script>")
            .unwrap();
        assert!(!body.contains('<'));
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), data);
    }
}
