use crate::{config::Config, v13};
use axum::{
    extract::{rejection::QueryRejection, Path, Query, Request, State},
    http::{header, Method, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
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

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(error: E) -> Self {
        Self::Storage(error.into())
    }
}

fn response_body(value: &Value) -> Result<Vec<u8>, ApiError> {
    let body = serde_json::to_vec(value)?;
    if body.len() > 4 * 1024 * 1024 {
        return Err(anyhow::anyhow!("Dashboard response exceeds 4 MiB").into());
    }
    Ok(body)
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

fn private_response(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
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
    let response = if !is_local(&request) {
        local_host_required(&app)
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
    private_response(response)
}

async fn index(State(app): State<App>, request: Request) -> Response {
    if !is_local(&request) {
        return private_response(local_host_required(&app));
    }
    let response = match tokio::fs::read_to_string(app.config.gui_dir.join("index.html")).await {
        Ok(html) => Html(html).into_response(),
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
            response_body(&v13::read(&config, &collection, &query, id.as_deref())?)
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

pub fn router(config: Arc<Config>) -> Router {
    let gui_dir = config.gui_dir.clone();
    let api_only = config.api_only;
    let app = App {
        config,
        reads: Arc::new(Semaphore::new(6)),
    };
    let api = Router::new()
        .route("/health", get(|| async { StatusCode::NO_CONTENT }))
        .route("/v13/{collection}", get(v13_list))
        .route("/v13/{collection}/{id}", get(v13_detail))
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
