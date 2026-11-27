//! Port of src/middleware.ts (login gate) and src/app/api/auth/route.ts.

use crate::api::{ApiResult, Req};
use crate::workspace::cookie;
use crate::{db, settings};
use axum::Json;
use axum::extract::Request;
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Redirect, Response};
use hmac::{Hmac, KeyInit, Mac};
use rusqlite::params;
use serde_json::json;
use sha2::Sha256;

/// The gate only checks that the auth cookie exists; secrets are checked at login.
pub async fn gate(req: Request, next: Next) -> Response {
    let p = req.uri().path().to_string();
    let open = p.starts_with("/share/")
        || p.starts_with("/api/share/")
        || p.starts_with("/api/mcp")
        || p == "/login"
        || p.starts_with("/api/auth")
        || p.starts_with("/_next")
        || p.starts_with("/assets/")
        || p == "/favicon.ico";
    if open {
        return next.run(req).await;
    }
    let h = req.headers();
    let needs = std::env::var("SEO_FORGE_REQUIRE_LOGIN").as_deref() == Ok("1")
        || cookie(h, "sf_required") == Some("1");
    if !needs || cookie(h, "sf_auth").is_some_and(|v| !v.is_empty()) {
        return next.run(req).await;
    }
    if p.starts_with("/api/") {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    let enc =
        percent_encoding::utf8_percent_encode(&p, percent_encoding::NON_ALPHANUMERIC).to_string();
    Redirect::temporary(&format!("/login?next={enc}")).into_response()
}

fn sign(v: &str) -> String {
    let key = settings::get_or_empty("app_password");
    let key = if key.is_empty() {
        "none".to_string()
    } else {
        key
    };
    // INFALLIBLE: HMAC accepts keys of any length.
    let mut m = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("hmac key");
    m.update(v.as_bytes());
    hex::encode(m.finalize().into_bytes())
}

fn with_cookies(mut res: Response, cookies: &[String]) -> Response {
    for c in cookies {
        if let Ok(v) = HeaderValue::from_str(c) {
            res.headers_mut().append(header::SET_COOKIE, v);
        }
    }
    res
}

pub async fn get(_req: Req) -> ApiResult {
    let pw = settings::get_or_empty("app_password");
    let res = Json(json!({ "required": !pw.is_empty() })).into_response();
    let flag = if pw.is_empty() { "0" } else { "1" };
    Ok(with_cookies(
        res,
        &[format!("sf_required={flag}; Path=/; Max-Age=31536000")],
    ))
}

/// `"abc".padEnd(64)`
fn pad64(s: &str) -> Vec<u8> {
    let mut v = s.as_bytes().to_vec();
    let units = s.encode_utf16().count();
    v.extend(std::iter::repeat_n(b' ', 64usize.saturating_sub(units)));
    v
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub async fn post(req: Req) -> ApiResult {
    let pw = settings::get_or_empty("app_password");
    let mut who = String::new();
    let mut role = "owner".to_string();
    let password = req.b_str("password").unwrap_or("");
    let token = req.b_str("token").unwrap_or("");
    if !password.is_empty() && !pw.is_empty() {
        let (a, b) = (pad64(password), pad64(&pw));
        if a.len() != b.len() {
            return crate::api::fail("Input buffers must have the same byte length", 500);
        }
        if constant_eq(&a, &b) {
            who = "owner".into();
        }
    }
    if who.is_empty()
        && !token.is_empty()
        && let Some(m) = db::get(
            "SELECT name, role FROM team_members WHERE token=?",
            params![token],
        )?
    {
        who = m["name"].as_str().unwrap_or("").to_string();
        role = m["role"].as_str().unwrap_or("").to_string();
        db::run(
            "UPDATE team_members SET last_seen=datetime('now') WHERE token=?",
            params![token],
        )?;
    }
    if who.is_empty() {
        return crate::api::fail("Invalid password or token", 401);
    }
    db::run(
        "INSERT INTO activity_log (member, action, detail) VALUES (?,?,?)",
        params![who, "login", role],
    )?;
    let res = Json(json!({ "ok": true, "who": who, "role": role })).into_response();
    let val = format!("{who}:{role}:{}", sign(&format!("{who}{role}")));
    let enc =
        percent_encoding::utf8_percent_encode(&val, percent_encoding::NON_ALPHANUMERIC).to_string();
    Ok(with_cookies(
        res,
        &[
            format!("sf_auth={enc}; Path=/; Max-Age=2592000; HttpOnly; SameSite=lax"),
            "sf_required=1; Path=/; Max-Age=31536000".to_string(),
        ],
    ))
}

pub async fn delete(_req: Req) -> ApiResult {
    let res = Json(json!({ "ok": true })).into_response();
    Ok(with_cookies(
        res,
        &["sf_auth=; Path=/; Max-Age=0".to_string()],
    ))
}
