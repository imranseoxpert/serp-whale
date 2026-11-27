//! Port of src/lib/workspace.ts: the `ws` cookie picks the workspace.

use crate::db;
use axum::http::HeaderMap;
use serde_json::Value;

pub fn list() -> anyhow::Result<Vec<Value>> {
    db::all(
        "SELECT id, name, logo, position FROM workspaces ORDER BY position, id",
        [],
    )
}

pub fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all("cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|p| {
            let (k, v) = p.trim().split_once('=')?;
            (k == name).then_some(v)
        })
}

/// `workspaceIdFromRequest`: the `ws` cookie when it names an existing workspace, else the first one.
pub fn from_headers(headers: &HeaderMap) -> i64 {
    let ids: Vec<i64> = list()
        .unwrap_or_default()
        .iter()
        .filter_map(|w| w["id"].as_i64())
        .collect();
    let wanted = cookie(headers, "ws")
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| *v != 0);
    match wanted {
        Some(v) if ids.contains(&v) => v,
        _ => ids.first().copied().unwrap_or(1),
    }
}
