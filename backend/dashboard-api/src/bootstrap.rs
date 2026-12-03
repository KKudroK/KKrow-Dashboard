use crate::{
    config::Config,
    ioc_reader, memory, provenance,
    repository::{self, Catalog, SharedCatalogData},
    routes::{case_response, response_body, Filters, Operation, ResponseCache},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub const MARKER: &str = "<!-- dashboard-bootstrap -->";
const SCRIPT_OPEN: &str = r#"<script id="dashboard-bootstrap" type="application/json">"#;
const MAX_EMBEDDED_RESPONSE_BYTES: usize = 1024 * 1024;
const KAIROS_VERBS: [&str; 9] = [
    "start", "close", "clone", "open", "exec", "read", "write", "send", "receive",
];

#[derive(Serialize)]
struct PreparedResponse {
    path: String,
    filters: Filters,
    data: Value,
}

struct Bootstrap<'a> {
    catalog: Catalog<'a>,
    cache: &'a ResponseCache,
    responses: Vec<PreparedResponse>,
    embedded_bytes: usize,
}

pub fn prepare(
    config: &Config,
    shared: &Arc<SharedCatalogData>,
    cache: &ResponseCache,
) -> Option<String> {
    let catalog = Catalog::open_shared(config, shared.clone()).ok()?;
    let mut preload = Bootstrap {
        catalog,
        cache,
        responses: Vec::new(),
        embedded_bytes: 0,
    };

    preload.warm("/case", Filters::default(), None, repository::case, true)?;
    preload.warm(
        "/workloads",
        first_page(40),
        None,
        repository::workloads,
        true,
    );
    preload.warm(
        "/memory/overview",
        Filters::default(),
        None,
        memory::overview,
        true,
    );
    preload.warm(
        "/memory/resources",
        Filters {
            go_linked: Some(true),
            ..first_page(1)
        },
        None,
        memory::resources,
        false,
    );
    preload.warm(
        "/memory/filters",
        first_page(8),
        None,
        memory::filters,
        false,
    );
    preload.provenance();
    preload.cfg("key");
    preload.cfg("all");
    preload.indicators();

    (!config.api_only).then(|| {
        startup_script(&json!({
            "prepared_at_ms": chrono::Utc::now().timestamp_millis(),
            "responses": preload.responses,
        }))
    })
}

impl Bootstrap<'_> {
    fn warm(
        &mut self,
        route: &'static str,
        filters: Filters,
        id: Option<&str>,
        operation: Operation,
        embed: bool,
    ) -> Option<Value> {
        let data = case_response(&self.catalog, &filters, id, operation).ok()?;
        let body = response_body(&data, 8).ok()?;
        if embed
            && !self.catalog.config.api_only
            && self.embedded_bytes + body.len() <= MAX_EMBEDDED_RESPONSE_BYTES
        {
            self.embedded_bytes += body.len();
            let path = match id {
                Some(id) => route.replace("{id}", id),
                None => route.to_owned(),
            };
            self.responses.push(PreparedResponse {
                path,
                filters: filters.clone(),
                data: data.clone(),
            });
        }
        self.cache
            .put_precomputed(self.catalog.config, route, id, &filters, body);
        Some(data)
    }

    fn provenance(&mut self) {
        let focus = Filters {
            provenance_scope: Some("focus".into()),
            ..first_page(80)
        };
        let Some(graph) = self.warm(
            "/provenance/graph",
            focus.clone(),
            None,
            provenance::graph,
            true,
        ) else {
            return;
        };
        for (index, id) in array(&graph["edges"])
            .iter()
            .take(15)
            .filter_map(|edge| edge["activity_id"].as_i64())
            .enumerate()
        {
            self.warm(
                "/provenance/activities/{id}",
                Filters::default(),
                Some(&id.to_string()),
                provenance::activity_detail,
                index == 0,
            );
        }
        for scope in ["all", "memory_only"] {
            self.warm(
                "/provenance/graph",
                Filters {
                    provenance_scope: Some(scope.into()),
                    ..focus.clone()
                },
                None,
                provenance::graph,
                false,
            );
        }
        for verb in KAIROS_VERBS {
            self.warm(
                "/provenance/graph",
                Filters {
                    verb: Some(verb.into()),
                    ..focus.clone()
                },
                None,
                provenance::graph,
                false,
            );
        }
        for state in ["residual", "retained", "in_progress"] {
            self.warm(
                "/provenance/graph",
                Filters {
                    temporal_state: Some(state.into()),
                    ..focus.clone()
                },
                None,
                provenance::graph,
                false,
            );
        }
        self.warm(
            "/provenance/graph",
            Filters {
                with_data_only: Some(true),
                ..focus.clone()
            },
            None,
            provenance::graph,
            false,
        );
        self.warm(
            "/provenance/graph",
            Filters {
                memory_only: Some(true),
                ..focus
            },
            None,
            provenance::graph,
            false,
        );
    }

    fn cfg(&mut self, scope: &str) {
        let filters = Filters {
            has_target: Some(true),
            view: Some("cfg".into()),
            scope: Some(scope.into()),
            ..first_page(40)
        };
        let embed = scope == "key";
        let Some(targets) = self.warm("/processes", filters, None, repository::processes, embed)
        else {
            return;
        };
        let Some(target) = array(&targets["items"])
            .iter()
            .find(|row| row["cfg_units"].as_u64().unwrap_or_default() > 0)
            .and_then(|row| row["target_id"].as_str())
        else {
            return;
        };
        let filters = Filters {
            target_id: Some(target.into()),
            view: Some("cfg".into()),
            scope: Some(scope.into()),
            ..first_page(40)
        };
        let Some(functions) = self.warm("/functions", filters, None, repository::functions, embed)
        else {
            return;
        };
        let Some(id) = array(&functions["items"])
            .iter()
            .find(|row| {
                array(&row["representations"])
                    .iter()
                    .filter_map(Value::as_str)
                    .any(|kind| kind.starts_with("control_flow:"))
            })
            .and_then(|row| row["id"].as_str())
        else {
            return;
        };
        for view in ["cfg", "pseudocode"] {
            self.warm(
                "/functions/{id}",
                Filters {
                    target_id: Some(target.into()),
                    view: Some(view.into()),
                    ..Filters::default()
                },
                Some(id),
                repository::function,
                embed,
            );
        }
    }

    fn indicators(&mut self) {
        let filters = Filters {
            view: Some("list".into()),
            ..first_page(40)
        };
        if let Some(list) = self.warm("/indicators", filters, None, ioc_reader::indicators, false) {
            for id in array(&list["items"])
                .iter()
                .take(5)
                .filter_map(|row| row["id"].as_str())
            {
                self.warm(
                    "/indicators/{id}",
                    Filters::default(),
                    Some(id),
                    ioc_reader::indicators,
                    false,
                );
            }
        }
    }
}

fn first_page(limit: usize) -> Filters {
    Filters {
        limit: Some(limit),
        offset: Some(0),
        ..Filters::default()
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn startup_script(data: &Value) -> String {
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
