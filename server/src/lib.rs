//! SERP Whale server: the Rust port of the Next.js API (see rust/MAP.md).
//!
//! Front door (ADR-001): ported routes answer here. Everything else goes to the original Next.js
//! server when `original` is set (porting phase), or to the static UI otherwise (Tauri app).
//! Kill switch: `RUST_ANYTHING_UNIT_<NAME>=original` sends a unit's routes back to the original.

#![allow(clippy::type_complexity)]

pub mod ai;
pub mod api;
pub mod auth;
pub mod cluster;
pub mod db;
pub mod dfs;
pub mod gmb_grid;
pub mod google;
pub mod js;
pub mod keyword_metrics;
pub mod reports;
pub mod routes;
pub mod scheduler;
pub mod scrape;
pub mod serp;
pub mod settings;
pub mod tools;
pub mod util;
pub mod workspace;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone, Debug, Default)]
pub struct Config {
    pub data_dir: PathBuf,
    /// Built UI (Vite `dist/`), served with an `index.html` fallback.
    pub static_dir: Option<PathBuf>,
    /// Base URL of the original Next.js server, for routes not ported yet.
    pub original: Option<String>,
    /// Serve the UI baked into the binary (feature `embed-ui`) instead of `static_dir`.
    pub embedded_ui: bool,
    /// Running inside the desktop app on the user's own machine: `/api/open-url` may open their browser.
    pub desktop: bool,
}

/// Set once at start from `Config::desktop`.
pub static DESKTOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(feature = "embed-ui")]
#[derive(rust_embed::RustEmbed)]
#[folder = "../ui/dist"]
struct EmbeddedUi;

/// The embedded UI: the asset at `path`, else `index.html` (client-side routes).
#[cfg(feature = "embed-ui")]
fn serve_embedded(path: &str) -> Response {
    let p = path.trim_start_matches('/');
    let (file, name) = match EmbeddedUi::get(p).filter(|_| !p.is_empty()) {
        Some(f) => (Some(f), p),
        None => (EmbeddedUi::get("index.html"), "index.html"),
    };
    match file {
        Some(f) => {
            let mime = f.metadata.mimetype().to_string();
            let cache = if name.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            (
                [
                    (axum::http::header::CONTENT_TYPE, mime),
                    (axum::http::header::CACHE_CONTROL, cache.to_string()),
                ],
                f.data.into_owned(),
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "UI not built").into_response(),
    }
}

#[cfg(not(feature = "embed-ui"))]
fn serve_embedded(_path: &str) -> Response {
    (StatusCode::NOT_FOUND, "UI not embedded in this build").into_response()
}

/// True unless `RUST_ANYTHING_UNIT_<NAME>=original` sends this unit back to the original.
pub fn unit_enabled(name: &str) -> bool {
    std::env::var(format!("RUST_ANYTHING_UNIT_{}", name.to_uppercase())).as_deref()
        != Ok("original")
}

pub fn router(cfg: &Config) -> Router {
    let mut app = Router::new();
    if unit_enabled("core") {
        app = app.merge(routes::core::router());
    }
    app = app.merge(tools::router());
    let state = Arc::new(cfg.clone());
    app.fallback_service(axum::routing::any(fallback_handler).with_state(state))
        .layer(axum::middleware::from_fn(auth::gate))
}

async fn fallback_handler(State(cfg): State<Arc<Config>>, req: Request) -> Response {
    if let Some(orig) = &cfg.original {
        return proxy(orig, req).await;
    }
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "Not found" })),
        )
            .into_response();
    }
    if cfg.embedded_ui {
        return serve_embedded(&path);
    }
    match &cfg.static_dir {
        Some(dir) => serve_static(dir, req).await,
        None => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}

async fn serve_static(dir: &std::path::Path, req: Request) -> Response {
    use tower::ServiceExt;
    let index = dir.join("index.html");
    let svc = tower_http::services::ServeDir::new(dir)
        .fallback(tower_http::services::ServeFile::new(index));
    match svc.oneshot(req).await {
        Ok(r) => r.into_response(),
        Err(e) => match e {},
    }
}

fn proxy_client() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .no_gzip()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            // INFALLIBLE: fixed options.
            .expect("proxy client")
    })
}

const HOP: &[&str] = &[
    "host",
    "connection",
    "transfer-encoding",
    "content-length",
    "keep-alive",
    "upgrade",
];

async fn proxy(orig: &str, req: Request) -> Response {
    let pq = req
        .uri()
        .path_and_query()
        .map(|p| p.as_str().to_string())
        .unwrap_or_else(|| "/".into());
    let method = reqwest::Method::from_bytes(req.method().as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);
    let mut rq = proxy_client().request(method, format!("{}{}", orig.trim_end_matches('/'), pq));
    for (k, v) in req.headers() {
        if !HOP.contains(&k.as_str()) {
            rq = rq.header(k.as_str(), v.as_bytes());
        }
    }
    let body = match axum::body::to_bytes(req.into_body(), usize::MAX).await {
        Ok(b) => b,
        Err(e) => return (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    };
    let res = match rq.body(body).send().await {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("original server unreachable: {e}"),
            )
                .into_response();
        }
    };
    let mut out = Response::builder().status(res.status().as_u16());
    for (k, v) in res.headers() {
        if !HOP.contains(&k.as_str())
            && let Ok(name) = HeaderName::from_bytes(k.as_str().as_bytes())
        {
            out = out.header(name, v.as_bytes());
        }
    }
    let bytes = res.bytes().await.unwrap_or_default();
    out.body(Body::from(bytes))
        .unwrap_or_else(|e| (StatusCode::BAD_GATEWAY, e.to_string()).into_response())
}

/// Open the database, start the scheduler (pure mode only) and serve on `addr` (port 0 = any free port).
/// Returns the bound address; the server runs on the current tokio runtime.
pub async fn start(cfg: Config, addr: SocketAddr) -> anyhow::Result<SocketAddr> {
    db::init(&cfg.data_dir)?;
    DESKTOP.store(cfg.desktop, std::sync::atomic::Ordering::Relaxed);
    tools::init();
    // While the original runs beside us it owns the scheduler, so tasks are not collected twice.
    if cfg.original.is_none() {
        scheduler::start();
    }
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let bound = listener.local_addr()?;
    let app = router(&cfg);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            tracing::error!("server: {e}");
        }
    });
    Ok(bound)
}
