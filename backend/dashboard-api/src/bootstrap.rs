use crate::{
    config::{CfgStartupLink, Config},
    repository::{self, Catalog},
    routes::{case_response, response_body, Filters, Operation},
};
use serde::Serialize;
use serde_json::{json, Value};

pub const MARKER: &str = "<!-- dashboard-bootstrap -->";
const SCRIPT_OPEN: &str = r#"<script id="dashboard-bootstrap" type="application/json">"#;

#[derive(Serialize)]
struct PreparedResponse {
    path: String,
    filters: Filters,
    data: Value,
}

pub fn prepare(config: &Config) -> Option<String> {
    if config.preload_cfg.is_empty() {
        return None;
    }
    let catalog = match Catalog::open(config) {
        Ok(catalog) => catalog,
        Err(error) => {
            eprintln!("Dashboard startup could not open the result: {error:#}");
            return None;
        }
    };
    let mut responses = Vec::new();
    read(
        &mut responses,
        &catalog,
        "/case",
        Filters::default(),
        None,
        repository::case,
    )?;
    for link in &config.preload_cfg {
        prepare_cfg(&mut responses, &catalog, link);
    }

    Some(startup_script(&json!({
        "prepared_at_ms": chrono::Utc::now().timestamp_millis(),
        "responses": responses
    })))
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

fn prepare_cfg(responses: &mut Vec<PreparedResponse>, catalog: &Catalog, link: &CfgStartupLink) {
    let default_target = read(
        responses,
        catalog,
        "/processes",
        Filters {
            has_target: Some(true),
            ..page_at(link.target_page)
        },
        None,
        repository::processes,
    )
    .and_then(|data| {
        let targets = items(data);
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
