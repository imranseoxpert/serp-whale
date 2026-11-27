//! Port of src/lib/settings.ts.

use crate::db;
use rusqlite::params;
use serde_json::{Map, Value, json};

pub const SETTING_KEYS: &[&str] = &[
    "dfs_login",
    "dfs_password",
    "dfs_sandbox",
    "dfs_default_metrics_source",
    "dfs_cache_days",
    "default_location_code",
    "default_location_name",
    "default_language_code",
    "openai_key",
    "anthropic_key",
    "openrouter_key",
    "gemini_key",
    "ollama_url",
    "ai_model",
    "embedding_model",
    "google_nlp_key",
    "textrazor_key",
    "dandelion_key",
    "google_places_key",
    "google_maps_js_key",
    "indexnow_key",
    "bing_webmaster_key",
    "smtp_host",
    "smtp_port",
    "smtp_user",
    "smtp_pass",
    "smtp_from",
    "wp_url",
    "wp_user",
    "wp_app_password",
    "backup_dir",
    "backup_s3_endpoint",
    "backup_s3_bucket",
    "backup_s3_key",
    "backup_s3_secret",
    "backup_s3_region",
    "backup_days",
    "backup_encrypt",
    "app_password",
    "brand_name",
    "brand_logo",
    "report_domain",
    "proxies",
    "proxy_workers",
    "proxy_delay",
];

pub const SECRET_KEYS: &[&str] = &[
    "dfs_password",
    "openai_key",
    "anthropic_key",
    "openrouter_key",
    "gemini_key",
    "google_nlp_key",
    "textrazor_key",
    "dandelion_key",
    "google_places_key",
    "google_maps_js_key",
    "indexnow_key",
    "bing_webmaster_key",
    "smtp_pass",
    "wp_app_password",
    "backup_s3_secret",
    "backup_s3_key",
    "app_password",
    "proxies",
];

/// Stored value, else the `KEY` environment variable, else `fallback`.
pub fn get(key: &str, fallback: &str) -> String {
    if let Ok(Some(v)) = db::text("SELECT value FROM settings WHERE key = ?", params![key]) {
        return v;
    }
    std::env::var(key.to_uppercase()).unwrap_or_else(|_| fallback.to_string())
}

pub fn get_or_empty(key: &str) -> String {
    get(key, "")
}

pub fn set(key: &str, value: &str) -> anyhow::Result<()> {
    db::run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn all(mask_secrets: bool) -> anyhow::Result<Value> {
    let mut out = Map::new();
    for r in db::all("SELECT key, value FROM settings", [])? {
        let k = r["key"].as_str().unwrap_or("").to_string();
        let v = r["value"].as_str().unwrap_or("").to_string();
        let shown = if mask_secrets && SECRET_KEYS.contains(&k.as_str()) && !v.is_empty() {
            let chars: Vec<char> = v.chars().collect();
            let tail: String = chars[chars.len().saturating_sub(4)..].iter().collect();
            format!("••••••••{tail}")
        } else {
            v
        };
        out.insert(k, Value::String(shown));
    }
    Ok(Value::Object(out))
}

pub fn defaults() -> Value {
    let code = get("default_location_code", "2840");
    let code = db::num(crate::util::num(&Value::String(code), f64::NAN));
    json!({
        "location_code": code,
        "location_name": get("default_location_name", "United States"),
        "language_code": get("default_language_code", "en"),
    })
}
