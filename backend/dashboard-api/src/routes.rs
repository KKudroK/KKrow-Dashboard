use crate::{
    config::Config,
    ioc_reader, network,
    repository::{self, Catalog},
};
use axum::{
    extract::{
        rejection::{PathRejection, QueryRejection},
        Path, Query, Request, State,
    },
    http::{header, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App {
    config: Arc<Config>,
    reads: Arc<Semaphore>,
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

#[derive(Default, Debug, Deserialize)]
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
    pub kind: Option<String>,
    pub scope: Option<String>,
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
                &self.process_id,
                &self.target_id,
                &self.peer_id,
                &self.kind,
                &self.scope,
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

type Operation = fn(&Catalog, &Filters, Option<&str>) -> ApiResult;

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
                let mut value = operation(&catalog, &filters, id.as_deref())?;
                value["case_id"] = json!(config.case_id());
                value["run_id"] = json!(catalog.run_id);
                let body = serde_json::to_vec(&value)?;
                if body.len() > 4 * 1024 * 1024 {
                    return Err(anyhow::anyhow!("Dashboard response exceeds 4 MiB").into());
                }
                Ok(body)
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

async fn api_policy(State(app): State<App>, request: Request, next: Next) -> Response {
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
    let local = authority
        .and_then(|value| value.parse::<axum::http::uri::Authority>().ok())
        .is_some_and(|value| {
            value.host() == "127.0.0.1" || value.host().eq_ignore_ascii_case("localhost")
        });
    let mut response = if !local {
        reply(
            &app,
            StatusCode::MISDIRECTED_REQUEST,
            "local_host_required",
            "Use the local dashboard address.",
        )
    } else if request.method() == Method::GET {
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
            .insert(header::ALLOW, "GET".parse().unwrap());
        response
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
}

async fn not_found(State(app): State<App>) -> Response {
    failure(&app, ApiError::Missing)
}

pub fn router(config: Arc<Config>) -> Router {
    let gui_dir = config.gui_dir.clone();
    let app = App {
        config,
        reads: Arc::new(Semaphore::new(6)),
    };
    let api = Router::new()
        .route("/case", list(repository::case))
        .route("/workloads", list(repository::workloads))
        .route("/processes", list(repository::processes))
        .route("/processes/{id}", detail(repository::process))
        .route("/functions", list(repository::functions))
        .route("/functions/{id}", detail(repository::function))
        .route("/network/summary", list(network::summary))
        .route("/network/peers", list(network::peers))
        .route("/network/evidence", list(network::evidence))
        .route("/network/evidence/{id}", detail(network::evidence))
        .route("/indicators", list(ioc_reader::indicators))
        .route("/indicators/{id}", detail(ioc_reader::indicators))
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(app.clone(), api_policy))
        .with_state(app);
    Router::new()
        .nest("/api/v1", api)
        .fallback_service(ServeDir::new(gui_dir))
}
