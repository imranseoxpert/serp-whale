//! Port of src/lib/api.ts: the `handler` wrapper, `ok`, `fail`, `body`, `csvResponse`.
//! Any error a handler returns becomes `500 {"error": message}`, as in the original.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{FromRequest, Request};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use std::collections::HashMap;

pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            message: message.into(),
        }
    }
}

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        let e: anyhow::Error = e.into();
        let message = format!("{e}");
        tracing::error!("{message}");
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

pub type ApiResult = Result<Response, ApiError>;

pub fn ok(v: Value) -> ApiResult {
    Ok(Json(v).into_response())
}

pub fn fail(message: impl Into<String>, status: u16) -> ApiResult {
    Err(ApiError::new(status, message))
}

pub fn csv_response(csv: String, filename: &str) -> ApiResult {
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        csv,
    )
        .into_response())
}

/// Everything a handler reads from the request: workspace, query, JSON body (lenient, `{}` on bad
/// JSON like `body()`), headers and the raw bytes.
pub struct Req {
    pub ws: i64,
    pub method: Method,
    pub query: HashMap<String, String>,
    pub body: Value,
    pub raw: Bytes,
    pub headers: HeaderMap,
    pub path: String,
}

impl Req {
    /// `searchParams.get(name)`
    pub fn q(&self, name: &str) -> Option<&str> {
        self.query.get(name).map(|s| s.as_str())
    }
    pub fn q_or<'a>(&'a self, name: &str, d: &'a str) -> &'a str {
        self.q(name).unwrap_or(d)
    }
    /// `Number(searchParams.get(name))` (NaN → `d`)
    pub fn q_num(&self, name: &str, d: f64) -> f64 {
        match self.q(name) {
            Some(s) => crate::util::num(&Value::String(s.to_string()), d),
            None => d,
        }
    }
    /// A body field (Null when missing).
    pub fn b(&self, key: &str) -> &Value {
        self.body.get(key).unwrap_or(&Value::Null)
    }
    /// `num(b.key, d)` from api.ts: missing → d (Number(undefined) is NaN), null → 0, NaN → d.
    pub fn b_num(&self, key: &str, d: f64) -> f64 {
        match self.body.get(key) {
            None => d,
            Some(v) => crate::util::num(v, d),
        }
    }
    /// `b.key || d`
    pub fn b_or<'a>(&'a self, key: &str, d: &'a str) -> String {
        match self.body.get(key) {
            Some(v) if crate::util::truthy(v) => crate::js::string(v),
            _ => d.to_string(),
        }
    }
    /// `b.key ?? d` as a string.
    pub fn b_nn(&self, key: &str, d: &str) -> String {
        crate::js::str_or(self.b(key), d)
    }
    pub fn b_str(&self, key: &str) -> Option<&str> {
        self.body.get(key).and_then(|v| v.as_str())
    }
}

impl<S: Send + Sync> FromRequest<S> for Req {
    type Rejection = ApiError;
    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let method = req.method().clone();
        let headers = req.headers().clone();
        let path = req.uri().path().to_string();
        let mut query = HashMap::new();
        if let Some(qs) = req.uri().query() {
            for (k, v) in url::form_urlencoded::parse(qs.as_bytes()) {
                query
                    .entry(k.into_owned())
                    .or_insert_with(|| v.into_owned());
            }
        }
        let raw = Bytes::from_request(req, state)
            .await
            .map_err(|e| ApiError::new(400, e.to_string()))?;
        let body = serde_json::from_slice(&raw).unwrap_or_else(|_| json!({}));
        let ws = crate::workspace::from_headers(&headers);
        Ok(Req {
            ws,
            method,
            query,
            body,
            raw,
            headers,
            path,
        })
    }
}
