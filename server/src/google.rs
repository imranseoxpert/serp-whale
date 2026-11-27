//! Port of src/lib/google.ts: service-account JWT auth and Google API calls (replaces google-auth-library).

use crate::{db, dfs::http};
use anyhow::{Result, anyhow, bail};
use rusqlite::params;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

pub const SCOPE_GSC: &[&str] = &["https://www.googleapis.com/auth/webmasters.readonly"];
pub const SCOPE_GSC_FULL: &[&str] = &["https://www.googleapis.com/auth/webmasters"];
pub const SCOPE_INDEXING: &[&str] = &["https://www.googleapis.com/auth/indexing"];
pub const SCOPE_GA4: &[&str] = &["https://www.googleapis.com/auth/analytics.readonly"];
pub const SCOPE_DRIVE: &[&str] = &["https://www.googleapis.com/auth/drive.file"];

pub fn service_accounts() -> Result<Vec<Value>> {
    db::all("SELECT * FROM service_accounts ORDER BY id", [])
}

/// (token, expiry unix seconds) per service account + scopes.
fn tokens() -> &'static Mutex<HashMap<String, (String, i64)>> {
    static T: OnceLock<Mutex<HashMap<String, (String, i64)>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

pub async fn access_token(sa_id: i64, scopes: &[&str]) -> Result<String> {
    let key = format!("{sa_id}:{}", scopes.join(","));
    let now = chrono::Utc::now().timestamp();
    if let Some((t, exp)) = tokens().lock().unwrap_or_else(|e| e.into_inner()).get(&key)
        && *exp - 60 > now
    {
        return Ok(t.clone());
    }
    let sa = db::get("SELECT * FROM service_accounts WHERE id=?", params![sa_id])?
        .ok_or_else(|| anyhow!("Service account not found. Add one in Settings → Google."))?;
    let creds: Value = serde_json::from_str(sa["json"].as_str().unwrap_or("{}"))?;
    let email = creds["client_email"].as_str().unwrap_or("");
    let pem = creds["private_key"].as_str().unwrap_or("");
    let token_uri = creds["token_uri"]
        .as_str()
        .unwrap_or("https://oauth2.googleapis.com/token");
    let claims = json!({ "iss": email, "scope": scopes.join(" "), "aud": token_uri, "iat": now, "exp": now + 3600 });
    let enc = jsonwebtoken::EncodingKey::from_rsa_pem(pem.as_bytes())?;
    let assertion = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::RS256),
        &claims,
        &enc,
    )?;
    let r = http()
        .post(token_uri)
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", assertion.as_str()),
        ])
        .send()
        .await?;
    let j: Value = r.json().await?;
    let Some(tok) = j["access_token"].as_str() else {
        bail!(
            "{}",
            j["error_description"]
                .as_str()
                .or(j["error"].as_str())
                .unwrap_or("Could not get a Google access token")
        );
    };
    let exp = now + j["expires_in"].as_i64().unwrap_or(3600);
    tokens()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (tok.to_string(), exp));
    Ok(tok.to_string())
}

/// `gapi(saId, scopes, url, {method, body})`
pub async fn gapi(
    sa_id: i64,
    scopes: &[&str],
    url: &str,
    method: Option<&str>,
    body: Option<&Value>,
) -> Result<Value> {
    let token = access_token(sa_id, scopes).await?;
    let m = method.unwrap_or(if body.is_some() { "POST" } else { "GET" });
    let mut rq = http()
        .request(reqwest::Method::from_bytes(m.as_bytes())?, url)
        .header("Authorization", format!("Bearer {token}"))
        .header("content-type", "application/json");
    if let Some(b) = body {
        rq = rq.body(b.to_string());
    }
    let r = rq.send().await?;
    let status = r.status();
    let text = r.text().await?;
    let j: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => bail!(
            "Google API {}: {}",
            status.as_u16(),
            text.chars().take(200).collect::<String>()
        ),
    };
    if !status.is_success() {
        bail!(
            "{}",
            j["error"]["message"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("Google API {}", status.as_u16()))
        );
    }
    Ok(j)
}
