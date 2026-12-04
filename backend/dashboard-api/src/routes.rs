use crate::{
    config::Config,
    evidence, ioc_reader, memory, provenance,
    repository::{self, Catalog, SharedCatalogData},
    v13,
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
use std::{
    collections::HashMap,
    fs,
    path::Path as FsPath,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, RwLock,
    },
    time::{Duration, UNIX_EPOCH},
};
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

const MAX_CACHE_ENTRIES: usize = 4096;
const MAX_CACHE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    route: &'static str,
    id: Option<String>,
    filters_json: String,
    ioc_stamp: Option<((u64, u128), (u64, u128))>,
}

fn file_stamp(path: &FsPath) -> (u64, u128) {
    match fs::metadata(path) {
        Ok(meta) => {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            (meta.len(), mtime)
        }
        Err(_) => (0, 0),
    }
}

fn route_uses_ioc_db(route: &str) -> bool {
    matches!(route, "/case" | "/indicators" | "/indicators/{id}")
}

fn ioc_stamp_for(config: &Config, route: &str) -> Option<((u64, u128), (u64, u128))> {
    if !route_uses_ioc_db(route) {
        return None;
    }
    let db = config.ioc_db.as_deref()?;
    let mut wal = db.as_os_str().to_os_string();
    wal.push("-wal");
    Some((file_stamp(db), file_stamp(FsPath::new(&wal))))
}

#[derive(Default)]
pub struct ResponseCache {
    entries: RwLock<HashMap<CacheKey, Arc<Vec<u8>>>>,
    bytes: AtomicUsize,
}

impl ResponseCache {
    pub fn new() -> Self {
        Self::default()
    }

    fn key(config: &Config, route: &'static str, id: Option<&str>, filters: &Filters) -> CacheKey {
        CacheKey {
            route,
            id: id.map(str::to_owned),
            filters_json: serde_json::to_string(filters).unwrap_or_default(),
            ioc_stamp: ioc_stamp_for(config, route),
        }
    }

    fn get(&self, key: &CacheKey) -> Option<Arc<Vec<u8>>> {
        self.entries.read().ok()?.get(key).cloned()
    }

    fn insert(&self, key: CacheKey, body: Arc<Vec<u8>>) {
        let size = body.len();
        if size > MAX_CACHE_BYTES / 4 {
            return;
        }
        let Ok(mut map) = self.entries.write() else {
            return;
        };
        if let Some(prev) = map.get(&key) {
            self.bytes.fetch_sub(prev.len(), Ordering::Relaxed);
        } else if map.len() >= MAX_CACHE_ENTRIES
            || self.bytes.load(Ordering::Relaxed).saturating_add(size) > MAX_CACHE_BYTES
        {
            return;
        }
        map.insert(key, body);
        self.bytes.fetch_add(size, Ordering::Relaxed);
    }

    pub(crate) fn put_precomputed(
        &self,
        config: &Config,
        route: &'static str,
        id: Option<&str>,
        filters: &Filters,
        body: Vec<u8>,
    ) {
        self.insert(Self::key(config, route, id, filters), Arc::new(body));
    }
}

#[derive(Clone)]
struct App {
    config: Arc<Config>,
    reads: Arc<Semaphore>,
    worker: Arc<WorkerControl>,
    cache: Arc<ResponseCache>,
    shared: Arc<SharedCatalogData>,
    startup: Option<Arc<str>>,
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
        self.map_page(rows, std::convert::identity)
    }

    pub fn map_page<T>(&self, rows: Vec<T>, render: impl FnMut(T) -> Value) -> Value {
        let limit = self.limit.unwrap_or(50);
        let offset = self.offset.unwrap_or(0);
        let total = rows.len();
        let items = rows
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(render)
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

pub(crate) fn response_body(value: &Value, limit_mib: usize) -> Result<Vec<u8>, ApiError> {
    let body = serde_json::to_vec(value)?;
    if body.len() > limit_mib * 1024 * 1024 {
        return Err(anyhow::anyhow!("Dashboard response exceeds {limit_mib} MiB").into());
    }
    Ok(body)
}

async fn run(
    app: App,
    route: &'static str,
    filters: Filters,
    id: Option<String>,
    operation: Operation,
) -> Response {
    let result = async {
        filters.validate()?;
        if id
            .as_ref()
            .is_some_and(|id| id.len() > 128 || id.is_empty())
        {
            return Err(ApiError::Invalid);
        }
        let cache_key = ResponseCache::key(&app.config, route, id.as_deref(), &filters);
        if let Some(hit) = app.cache.get(&cache_key) {
            return Ok::<_, ApiError>(hit);
        }
        let permit =
            tokio::time::timeout(Duration::from_secs(10), app.reads.clone().acquire_owned())
                .await
                .map_err(|_| ApiError::Busy)?
                .map_err(|_| anyhow::anyhow!("Dashboard is shutting down"))?;
        let config = app.config.clone();
        let shared = app.shared.clone();
        let body = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
            let _permit = permit;
            let catalog = Catalog::open_shared(&config, shared)?;
            let value = case_response(&catalog, &filters, id.as_deref(), operation)?;
            response_body(&value, 8)
        })
        .await
        .map_err(|e| ApiError::Storage(e.into()))??;
        let arc = Arc::new(body);
        app.cache.insert(cache_key, arc.clone());
        Ok::<_, ApiError>(arc)
    }
    .await;
    match result {
        Ok(body) => (
            [(header::CONTENT_TYPE, "application/json")],
            body.as_ref().clone(),
        )
            .into_response(),
        Err(error) => failure(&app, error),
    }
}

fn list(route: &'static str, operation: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>, query: Result<Query<Filters>, QueryRejection>| async move {
            let Ok(Query(filters)) = query else {
                return failure(&app, ApiError::Invalid);
            };
            run(app, route, filters, None, operation).await
        },
    )
}

fn detail(route: &'static str, operation: Operation) -> axum::routing::MethodRouter<App> {
    get(
        move |State(app): State<App>,
              path: Result<Path<String>, PathRejection>,
              query: Result<Query<Filters>, QueryRejection>| async move {
            let (Ok(Path(id)), Ok(Query(filters))) = (path, query) else {
                return failure(&app, ApiError::Invalid);
            };
            run(app, route, filters, Some(id), operation).await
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
    if request.method() != Method::GET && request.uri().path().starts_with("/v13/") {
        let mut response = reply(
            &app,
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
            "Use GET.",
        );
        response
            .headers_mut()
            .insert(header::ALLOW, "GET".parse().unwrap());
        return private_response(response);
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
        Ok(html) => {
            let html = match app.startup.as_deref() {
                Some(startup) => html.replacen(crate::bootstrap::MARKER, startup, 1),
                None => html,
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

async fn v13_read(app: App, collection: String, id: Option<String>, query: v13::Query) -> Response {
    let result = async {
        query.validate()?;
        if id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 256 || id.chars().any(char::is_control))
        {
            return Err(ApiError::Invalid);
        }
        let permit = app
            .reads
            .clone()
            .try_acquire_owned()
            .map_err(|error| ApiError::Storage(error.into()))?;
        let config = app.config.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            response_body(&v13::read(&config, &collection, &query, id.as_deref())?, 4)
        })
        .await?
    }
    .await;
    match result {
        Ok(body) => ([(header::CONTENT_TYPE, "application/json")], body).into_response(),
        Err(error) => failure(&app, error),
    }
}

async fn v13_list(
    State(app): State<App>,
    Path(collection): Path<String>,
    query: Result<Query<v13::Query>, QueryRejection>,
) -> Response {
    match query {
        Ok(Query(query)) => v13_read(app, collection, None, query).await,
        Err(_) => failure(&app, ApiError::Invalid),
    }
}

async fn v13_detail(
    State(app): State<App>,
    Path((collection, id)): Path<(String, String)>,
    query: Result<Query<v13::Query>, QueryRejection>,
) -> Response {
    match query {
        Ok(Query(query)) => v13_read(app, collection, Some(id), query).await,
        Err(_) => failure(&app, ApiError::Invalid),
    }
}

pub fn router(
    config: Arc<Config>,
    shared: Arc<SharedCatalogData>,
    cache: Arc<ResponseCache>,
    startup: Option<String>,
) -> Router {
    let gui_dir = config.gui_dir.clone();
    let api_only = config.api_only;
    let worker = Arc::new(WorkerControl::new(config.clone()));
    let app = App {
        config,
        reads: Arc::new(Semaphore::new(6)),
        worker,
        cache,
        shared,
        startup: startup.map(Arc::from),
    };
    let api = Router::new()
        .route("/health", get(|| async { StatusCode::NO_CONTENT }))
        .route("/v13/{collection}", get(v13_list))
        .route("/v13/{collection}/{id}", get(v13_detail))
        .route("/case", list("/case", repository::case))
        .route("/evidence/files", list("/evidence/files", evidence::files))
        .route("/evidence/shared-keys", list("/evidence/shared-keys", evidence::shared_keys))
        .route(
            "/evidence/shared-keys/{id}",
            detail("/evidence/shared-keys/{id}", evidence::key_holders),
        )
        .route(
            "/memory/overview",
            list("/memory/overview", memory::overview),
        )
        .route(
            "/memory/resources",
            list("/memory/resources", memory::resources),
        )
        .route("/memory/filters", list("/memory/filters", memory::filters))
        .route("/memory/threads", list("/memory/threads", memory::threads))
        .route("/memory/stacks", list("/memory/stacks", memory::stacks))
        .route(
            "/provenance/graph",
            list("/provenance/graph", provenance::graph),
        )
        .route(
            "/provenance/activities/{id}",
            detail("/provenance/activities/{id}", provenance::activity_detail),
        )
        .route(
            "/provenance/requests",
            list("/provenance/requests", provenance::requests),
        )
        .route(
            "/provenance/activity",
            list("/provenance/activity", provenance::activity),
        )
        .route(
            "/bytes/{sha256}",
            detail("/bytes/{sha256}", provenance::bytes),
        )
        .route("/workloads", list("/workloads", repository::workloads))
        .route("/processes", list("/processes", repository::processes))
        .route(
            "/processes/{id}",
            detail("/processes/{id}", repository::process),
        )
        .route("/functions", list("/functions", repository::functions))
        .route(
            "/functions/{id}",
            detail("/functions/{id}", repository::function),
        )
        .route("/indicators", list("/indicators", ioc_reader::indicators))
        .route(
            "/indicators/{id}",
            detail("/indicators/{id}", ioc_reader::indicators),
        )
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
