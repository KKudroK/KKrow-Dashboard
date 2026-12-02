use crate::{
    bootstrap,
    config::Config,
    ioc_reader, network,
    repository::{self, Catalog},
    vt_control::WorkerControl,
};
use axum::{
    body::Bytes,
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
use std::sync::Arc;
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App {
    config: Arc<Config>,
    reads: Arc<Semaphore>,
    startup: Option<Bytes>,
    startup_html: Option<Arc<str>>,
    worker: Arc<WorkerControl>,
}

#[derive(Debug)]
pub enum ApiError {
    Invalid,
    Missing,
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
    pub baseline_pod_uid: Option<String>,
    pub target_pod_uid: Option<String>,
    pub baseline_node: Option<String>,
    pub target_node: Option<String>,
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
}

impl Filters {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !(1..=200).contains(&self.limit.unwrap_or(50))
            || self.offset.unwrap_or(0) > i32::MAX as usize
            || [
                &self.node,
                &self.pod_uid,
                &self.baseline_pod_uid,
                &self.target_pod_uid,
                &self.baseline_node,
                &self.target_node,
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
    if body.len() > 4 * 1024 * 1024 {
        return Err(anyhow::anyhow!("Dashboard response exceeds 4 MiB").into());
    }
    Ok(body)
}

fn run(
    app: App,
    filters: Filters,
    id: Option<String>,
    operation: Operation,
) -> impl std::future::Future<Output = Response> + Send {
    async move {
        let result = async {
            filters.validate()?;
            if id
                .as_ref()
                .is_some_and(|id| id.len() > 128 || id.is_empty())
            {
                return Err(ApiError::Invalid);
            }
            let permit = app
                .reads
                .clone()
                .try_acquire_owned()
                .map_err(|e| ApiError::Storage(e.into()))?;
            let config = app.config.clone();
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                let catalog = Catalog::open(&config)?;
                response_body(&case_response(
                    &catalog,
                    &filters,
                    id.as_deref(),
                    operation,
                )?)
            })
            .await?
        }
        .await;
        match result {
            Ok(body) => ([(header::CONTENT_TYPE, "application/json")], body).into_response(),
            Err(error) => failure(&app, error),
        }
    }
}

fn failure(app: &App, error: ApiError) -> Response {
    match error {
        ApiError::Invalid => reply(
            app,
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Invalid filter or identifier.",
        ),
        ApiError::Missing => reply(
            app,
            StatusCode::NOT_FOUND,
            "not_found",
            "The requested record was not found.",
        ),
        ApiError::Storage(error) => {
            eprintln!("Dashboard read failed: {error:#}");
            reply(
                app,
                StatusCode::SERVICE_UNAVAILABLE,
                "result_unavailable",
                "The analysis result or requested evidence is unavailable.",
            )
        }
    }
}

fn reply(app: &App, status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        axum::Json(json!({
            "case_id": app.config.case_id(), "error": {"code": code, "message": message}
        })),
    )
        .into_response()
}

fn list(op: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>, query: Result<Query<Filters>, QueryRejection>| async move {
            match query {
                Ok(Query(filters)) => run(app, filters, None, op).await,
                Err(_) => failure(&app, ApiError::Invalid),
            }
        },
    )
}

fn detail(op: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>,
              path: Result<Path<String>, PathRejection>,
              query: Result<Query<Filters>, QueryRejection>| async move {
            match (path, query) {
                (Ok(Path(id)), Ok(Query(filters))) => run(app, filters, Some(id), op).await,
                _ => failure(&app, ApiError::Invalid),
            }
        },
    )
}

fn is_local(request: &Request) -> bool {
    let authority = request
        .uri()
        .authority()
        .map(|value| value.as_str())
        .or_else(|| {
            request
                .headers()
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
        });
    authority
        .and_then(|value| value.parse::<axum::http::uri::Authority>().ok())
        .is_some_and(|value| {
            value.host() == "127.0.0.1" || value.host().eq_ignore_ascii_case("localhost")
        })
}

fn local_host_required(app: &App) -> Response {
    reply(
        app,
        StatusCode::MISDIRECTED_REQUEST,
        "local_host_required",
        "Use the local dashboard address.",
    )
}

async fn api_policy(State(app): State<App>, request: Request, next: Next) -> Response {
    let key_write = request.method() == Method::POST
        && matches!(
            request.uri().path(),
            "/virustotal/key" | "/api/v1/virustotal/key"
        );
    let response = if !is_local(&request) {
        local_host_required(&app)
    } else if key_write && !same_origin(&request) {
        reply(
            &app,
            StatusCode::FORBIDDEN,
            "origin_required",
            "Use this Dashboard page to save the key.",
        )
    } else if request.method() == Method::GET || key_write {
        next.run(request).await
    } else {
        let mut response = reply(
            &app,
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
            "Use GET.",
        );
        response
            .headers_mut()
            .insert(header::ALLOW, "GET, POST".parse().unwrap());
        response
    };
    private_response(response)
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
            let html = match &app.startup_html {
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

async fn startup_data(State(app): State<App>) -> Response {
    match app.startup {
        Some(data) => ([(header::CONTENT_TYPE, "application/json")], data).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn not_found(State(app): State<App>) -> Response {
    failure(&app, ApiError::Missing)
}

pub fn router(config: Arc<Config>, startup: Option<String>) -> Router {
    let gui_dir = config.gui_dir.clone();
    let api_only = config.api_only;
    let worker = WorkerControl::new(config.clone());
    let (startup, startup_html) = match (api_only, startup) {
        (true, Some(json)) => (Some(Bytes::from(json)), None),
        (false, Some(json)) => (None, Some(Arc::from(bootstrap::startup_script(&json)))),
        (_, None) => (None, None),
    };
    let app = App {
        config,
        reads: Arc::new(Semaphore::new(6)),
        startup,
        startup_html,
        worker,
    };
    let api = Router::new()
        .route("/health", get(|| async { StatusCode::NO_CONTENT }))
        .route("/bootstrap", get(startup_data))
        .route("/case", list(repository::case))
        .route("/workloads", list(repository::workloads))
        .route("/processes", list(repository::processes))
        .route("/processes/{id}", detail(repository::process))
        .route("/functions", list(repository::functions))
        .route("/functions/{id}", detail(repository::function))
        .route("/network/summary", list(network::summary))
        .route("/network/control-calls", list(network::control_calls))
        .route("/network/pod-diff", list(network::pod_diff))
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
    let router = Router::new().nest("/api/v1", api);
    if api_only {
        return router;
    }
    Router::new()
        .route("/", get(index))
        .route("/index.html", get(index))
        .with_state(app)
        .merge(router)
        .fallback_service(ServeDir::new(gui_dir))
}
