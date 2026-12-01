use crate::{
    bootstrap,
    config::Config,
    ioc_reader, memory, network, provenance,
    repository::{self, Catalog},
    vt_control::WorkerControl,
};
use axum::{
    extract::{
        rejection::{JsonRejection, PathRejection, QueryRejection},
        DefaultBodyLimit, Json, Path, Query, Request, State,
    },
    http::{header, Method, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App {
    config: Arc<Config>,
    reads: Arc<Semaphore>,
    startup: Option<Arc<str>>,
    worker: Arc<WorkerControl>,
}

#[derive(Debug)]
pub enum ApiError {
    Invalid,
    Missing,
    Busy,
    Storage(anyhow::Error),
}

pub type ApiResult = Result<Value, ApiError>;

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(error: E) -> Self {
        Self::Storage(error.into())
    }
}

#[derive(Clone, Default, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct Filters {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub node: Option<String>,
    pub pod_uid: Option<String>,
    pub process_id: Option<String>,
    pub target_id: Option<String>,
    pub has_target: Option<bool>,
    pub peer_id: Option<String>,
    pub protocol: Option<String>,
    pub socket_evidence_id: Option<String>,
    pub kind: Option<String>,
    pub scope: Option<String>,
    pub socket_group: Option<String>,
    pub view: Option<String>,
    pub status: Option<String>,
    pub fd: Option<i64>,
    pub goroutine_id: Option<String>,
    pub go_linked: Option<bool>,
    pub verb: Option<String>,
    pub temporal_state: Option<String>,
    pub provenance_scope: Option<String>,
    pub with_data_only: Option<bool>,
    pub memory_only: Option<bool>,
    pub search: Option<String>,
    pub byte_offset: Option<usize>,
    pub byte_length: Option<usize>,
}

impl Filters {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.fd.is_some_and(|n| n < 0)
            || !(1..=500).contains(&self.limit.unwrap_or(50))
            || self.offset.unwrap_or(0) > i32::MAX as usize
            || self.byte_length.is_some_and(|n| n == 0 || n > 65536)
            || [
                &self.node,
                &self.pod_uid,
                &self.process_id,
                &self.target_id,
                &self.peer_id,
                &self.protocol,
                &self.socket_evidence_id,
                &self.kind,
                &self.scope,
                &self.socket_group,
                &self.view,
                &self.status,
                &self.goroutine_id,
                &self.verb,
                &self.temporal_state,
                &self.provenance_scope,
                &self.search,
            ]
            .into_iter()
            .flatten()
            .any(|v| v.is_empty() || v.len() > 256 || v.chars().any(char::is_control))
        {
            return Err(ApiError::Invalid);
        }
        Ok(())
    }

    pub fn page(&self, rows: Vec<Value>) -> Value {
        let limit = self.limit.unwrap_or(50);
        let offset = self.offset.unwrap_or(0);
        let total = rows.len();
        let items = rows
            .into_iter()
            .skip(offset)
            .take(limit)
            .collect::<Vec<_>>();
        json!({"items": items, "total": total, "limit": limit, "offset": offset})
    }

    pub fn require_values(value: Option<&str>, valid: &[&str]) -> Result<(), ApiError> {
        if value.is_some_and(|value| !valid.contains(&value)) {
            return Err(ApiError::Invalid);
        }
        Ok(())
    }
}

pub(crate) type Operation = fn(&Catalog, &Filters, Option<&str>) -> ApiResult;

pub(crate) fn case_response(
    catalog: &Catalog,
    filters: &Filters,
    id: Option<&str>,
    operation: Operation,
) -> ApiResult {
    let mut value = operation(catalog, filters, id)?;
    value["case_id"] = json!(catalog.config.case_id());
    value["run_id"] = json!(catalog.run_id);
    Ok(value)
}

pub(crate) fn response_body(value: &Value) -> Result<Vec<u8>, ApiError> {
    let body = serde_json::to_vec(value)?;
    if body.len() > 8 * 1024 * 1024 {
        return Err(anyhow::anyhow!("Dashboard response exceeds 8 MiB").into());
    }
    Ok(body)
}

async fn run(app: App, filters: Filters, id: Option<String>, operation: Operation) -> Response {
    let result = async {
        filters.validate()?;
        if id
            .as_ref()
            .is_some_and(|id| id.len() > 128 || id.is_empty())
        {
            return Err(ApiError::Invalid);
        }
        let permit =
            tokio::time::timeout(Duration::from_secs(10), app.reads.clone().acquire_owned())
                .await
                .map_err(|_| ApiError::Busy)?
                .map_err(|_| anyhow::anyhow!("Dashboard is shutting down"))?;
        let config = app.config.clone();
        let body = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
            let _permit = permit;
            let catalog = Catalog::open(&config)?;
            let value = case_response(&catalog, &filters, id.as_deref(), operation)?;
            response_body(&value)
        })
        .await
        .map_err(|e| ApiError::Storage(e.into()))??;
        Ok::<_, ApiError>(body)
    }
    .await;
    match result {
        Ok(body) => ([(header::CONTENT_TYPE, "application/json")], body).into_response(),
        Err(error) => failure(&app, error),
    }
}

fn list(operation: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>, query: Result<Query<Filters>, QueryRejection>| async move {
            let Ok(Query(filters)) = query else {
                return failure(&app, ApiError::Invalid);
            };
            run(app, filters, None, operation).await
        },
    )
}

fn detail(operation: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>,
              path: Result<Path<String>, PathRejection>,
              query: Result<Query<Filters>, QueryRejection>| async move {
            let (Ok(Path(id)), Ok(Query(filters))) = (path, query) else {
                return failure(&app, ApiError::Invalid);
            };
            run(app, filters, Some(id), operation).await
        },
    )
}

fn reply(app: &App, status: StatusCode, code: &str, message: &str) -> Response {
    let body = json!({"case_id": app.config.case_id(), "error": code, "message": message});
    (status, axum::Json(body)).into_response()
}

fn failure(app: &App, error: ApiError) -> Response {
    match error {
        ApiError::Invalid => reply(
            app,
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Invalid request parameter.",
        ),
        ApiError::Missing => reply(
            app,
            StatusCode::NOT_FOUND,
            "not_found",
            "The requested record was not found.",
        ),
        ApiError::Busy => reply(
            app,
            StatusCode::TOO_MANY_REQUESTS,
            "busy",
            "Dashboard read queue is busy",
        ),
        ApiError::Storage(error) => {
            eprintln!("Dashboard storage read failed: {error:#}");
            reply(
                app,
                StatusCode::SERVICE_UNAVAILABLE,
                "storage_error",
                "Could not read the analysis database.",
            )
        }
    }
}

fn is_local_host(host: &str) -> bool {
    let host = host.trim();
    if let Some(rest) = host.strip_prefix("[::1]") {
        return rest.is_empty() || rest.starts_with(':');
    }
    let name = host.split(':').next().unwrap_or(host);
    name.eq_ignore_ascii_case("localhost") || name == "127.0.0.1"
}

fn is_local(request: &Request) -> bool {
    request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(is_local_host)
}

fn local_host_required(app: &App) -> Response {
    reply(
        app,
        StatusCode::FORBIDDEN,
        "local_host_required",
        "Local host access is required.",
    )
}

fn same_origin(request: &Request) -> bool {
    let Some(host) = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        == Some(format!("http://{host}").as_str())
}

async fn api_policy(State(app): State<App>, request: Request, next: Next) -> Response {
    if !is_local(&request) {
        return private_response(local_host_required(&app));
    }
    if request.method() != Method::GET && !same_origin(&request) {
        return private_response(reply(
            &app,
            StatusCode::FORBIDDEN,
            "origin_required",
            "Cross-origin requests are not allowed.",
        ));
    }
    private_response(next.run(request).await)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VirusTotalKey {
    key: String,
}

async fn save_virustotal_key(
    State(app): State<App>,
    payload: Result<Json<VirusTotalKey>, JsonRejection>,
) -> Response {
    let Ok(Json(payload)) = payload else {
        return reply(
            &app,
            StatusCode::BAD_REQUEST,
            "invalid_key",
            "Enter a valid API key.",
        );
    };
    if payload.key.trim().is_empty()
        || payload.key.len() > 256
        || !payload.key.is_ascii()
        || payload.key.chars().any(char::is_control)
    {
        return reply(
            &app,
            StatusCode::BAD_REQUEST,
            "invalid_key",
            "Enter a valid API key.",
        );
    }
    match app.worker.save_and_start(&payload.key) {
        Ok(()) => axum::Json(app.worker.status()).into_response(),
        Err(error) => {
            eprintln!("VirusTotal setup failed: {error:#}");
            reply(
                &app,
                StatusCode::SERVICE_UNAVAILABLE,
                "setup_failed",
                "Could not save the key or start IoC Worker.",
            )
        }
    }
}

fn private_response(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
}

async fn index(State(app): State<App>, request: Request) -> Response {
    if !is_local(&request) {
        return private_response(local_host_required(&app));
    }
    let response = match tokio::fs::read_to_string(app.config.gui_dir.join("index.html")).await {
        Ok(template) => {
            let html = match &app.startup {
                Some(startup) => template.replacen(bootstrap::MARKER, startup, 1),
                None => template,
            };
            Html(html).into_response()
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            StatusCode::NOT_FOUND.into_response()
        }
        Err(error) => {
            eprintln!("Dashboard could not read index.html: {error}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    };
    private_response(response)
}

async fn not_found(State(app): State<App>) -> Response {
    failure(&app, ApiError::Missing)
}

pub fn router(config: Arc<Config>, startup: Option<String>) -> Router {
    let gui_dir = config.gui_dir.clone();
    let worker = Arc::new(WorkerControl::new(config.clone()));
    let app = App {
        config,
        reads: Arc::new(Semaphore::new(6)),
        startup: startup.map(Arc::from),
        worker,
    };
    let api = Router::new()
        .route("/case", list(repository::case))
        .route("/memory/overview", list(memory::overview))
        .route("/memory/resources", list(memory::resources))
        .route("/memory/filters", list(memory::filters))
        .route("/memory/threads", list(memory::threads))
        .route("/memory/stacks", list(memory::stacks))
        .route("/provenance/graph", list(provenance::graph))
        .route("/provenance/activities/{id}", detail(provenance::activity_detail))
        .route("/provenance/requests", list(provenance::requests))
        .route("/provenance/activity", list(provenance::activity))
        .route("/bytes/{sha256}", detail(provenance::bytes))
        .route("/workloads", list(repository::workloads))
        .route("/processes", list(repository::processes))
        .route("/processes/{id}", detail(repository::process))
        .route("/functions", list(repository::functions))
        .route("/functions/{id}", detail(repository::function))
        .route("/network/summary", list(network::summary))
        .route("/network/peers", list(network::peers))
        .route("/network/tcp-queues", list(network::tcp_queues))
        .route("/network/evidence", list(network::evidence))
        .route("/network/evidence/{id}", detail(network::evidence))
        .route("/indicators", list(ioc_reader::indicators))
        .route("/indicators/{id}", detail(ioc_reader::indicators))
        .route(
            "/virustotal/status",
            get(|State(app): State<App>| async move { axum::Json(app.worker.status()) }),
        )
        .route(
            "/virustotal/key",
            post(save_virustotal_key).layer(DefaultBodyLimit::max(1024)),
        )
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(app.clone(), api_policy))
        .with_state(app.clone());
    Router::new()
        .route("/", get(index))
        .route("/index.html", get(index))
        .with_state(app)
        .nest("/api/v1", api)
        .fallback_service(ServeDir::new(gui_dir))
}
