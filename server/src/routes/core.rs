//! Core routes: auth, workspaces, settings, locations, languages, reports, task monitor, dashboard,
//! annotations. Ports of src/app/api/<name>/route.ts.

use crate::api::{ApiResult, Req, ok};
use crate::util::truthy;
use crate::{ai, db, dfs, reports, settings};
use anyhow::anyhow;
use axum::Router;
use axum::extract::Path;
use axum::routing::{get, post};
use rusqlite::params;
use serde_json::{Map, Value, json};

pub fn router() -> Router {
    Router::new()
        .route(
            "/api/auth",
            get(crate::auth::get)
                .post(crate::auth::post)
                .delete(crate::auth::delete),
        )
        .route(
            "/api/workspaces",
            get(ws_list)
                .post(ws_create)
                .put(ws_update)
                .delete(ws_delete),
        )
        .route("/api/workspaces/move", post(ws_move))
        .route("/api/app-info", get(app_info))
        .route("/api/open-url", post(open_url))
        .route("/api/settings", get(settings_get).post(settings_post))
        .route("/api/settings/test", post(settings_test))
        .route("/api/settings/defaults", get(settings_defaults))
        .route("/api/locations", get(locations))
        .route("/api/languages", get(languages))
        .route("/api/reports", get(reports_list))
        .route(
            "/api/reports/{id}",
            get(report_get).delete(report_delete).patch(report_patch),
        )
        .route(
            "/api/task-monitor",
            get(task_monitor).post(task_monitor_post),
        )
        .route("/api/dashboard", get(dashboard))
        .route(
            "/api/annotations",
            get(annotations_get)
                .post(annotations_post)
                .delete(annotations_delete),
        )
}

pub fn id_of(s: &str) -> i64 {
    crate::util::num(&Value::String(s.to_string()), 0.0) as i64
}

/* workspaces */

const WS_TABLES: &[&str] = &[
    "reports",
    "rank_trackers",
    "gmb_trackers",
    "llm_trackers",
    "keyword_lists",
    "gsc_properties",
    "review_fetchers",
    "automations",
    "embeddings",
    "seo_tests",
    "gsc_trackers",
    "ga4_properties",
    "gmb_groups",
];
const MOVABLE: &[&str] = &[
    "reports",
    "rank_trackers",
    "gmb_trackers",
    "llm_trackers",
    "keyword_lists",
    "gsc_properties",
    "review_fetchers",
    "automations",
    "seo_tests",
    "gsc_trackers",
    "ga4_properties",
    "gmb_groups",
];

async fn ws_list(_r: Req) -> ApiResult {
    ok(json!(crate::workspace::list()?))
}

async fn ws_create(r: Req) -> ApiResult {
    let name = r.b_str("name").map(str::trim).unwrap_or("");
    if name.is_empty() {
        return Err(anyhow!("Name required").into());
    }
    let max = db::int("SELECT COALESCE(MAX(position),0) m FROM workspaces", [])?;
    let (_, id) = db::run(
        "INSERT INTO workspaces (name, logo, position) VALUES (?,?,?)",
        params![name, r.b_str("logo"), max + 1],
    )?;
    ok(json!({ "id": id }))
}

async fn ws_update(r: Req) -> ApiResult {
    if let Some(order) = r.b("order").as_array() {
        for (i, id) in order.iter().enumerate() {
            db::run(
                "UPDATE workspaces SET position=? WHERE id=?",
                params![i as i64, db::sql(id)],
            )?;
        }
    }
    let has = r.body.get("name").is_some() || r.body.get("logo").is_some();
    if truthy(r.b("id")) && has {
        db::run(
            "UPDATE workspaces SET name=COALESCE(?,name), logo=COALESCE(?,logo) WHERE id=?",
            params![
                db::sql(r.b("name")),
                db::sql(r.b("logo")),
                db::sql(r.b("id"))
            ],
        )?;
    }
    ok(json!({ "ok": true }))
}

async fn ws_delete(r: Req) -> ApiResult {
    let id = r.q_num("id", 0.0) as i64;
    if db::int("SELECT COUNT(*) c FROM workspaces", [])? <= 1 {
        return Err(anyhow!("Cannot delete the last workspace").into());
    }
    for t in WS_TABLES {
        let c = db::int(
            &format!("SELECT COUNT(*) c FROM {t} WHERE workspace_id=?"),
            params![id],
        )?;
        if c > 0 {
            return Err(anyhow!(
                "Workspace still has {c} record(s) in {t}. Move or delete them first."
            )
            .into());
        }
    }
    db::run("DELETE FROM workspaces WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

async fn ws_move(r: Req) -> ApiResult {
    let table = r.b_str("table").unwrap_or("");
    if !MOVABLE.contains(&table) {
        return Err(anyhow!("Unsupported table").into());
    }
    let ids = r.b("ids").as_array().cloned().unwrap_or_default();
    for id in &ids {
        db::run(
            &format!("UPDATE {table} SET workspace_id=? WHERE id=?"),
            params![db::sql(r.b("to")), db::sql(id)],
        )?;
    }
    ok(json!({ "moved": ids.len() }))
}

/* settings */

async fn settings_get(_r: Req) -> ApiResult {
    ok(settings::all(true)?)
}

async fn settings_post(r: Req) -> ApiResult {
    if let Some(o) = r.body.as_object() {
        for (k, v) in o {
            if !settings::SETTING_KEYS.contains(&k.as_str()) {
                continue;
            }
            let s = match v {
                Value::Null => String::new(),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            if settings::SECRET_KEYS.contains(&k.as_str()) && s.starts_with("••••") {
                continue; // untouched masked value
            }
            settings::set(k, &s)?;
        }
    }
    if r.body.get("dfs_login").is_some() || r.body.get("dfs_password").is_some() {
        db::run("DELETE FROM locations", [])?;
    }
    ok(json!({ "ok": true }))
}

async fn settings_test(r: Req) -> ApiResult {
    match r.b_str("what") {
        Some("dfs") => {
            let msg = match dfs::get_balance().await? {
                Some(b) => format!(
                    "Connected as {}. Balance: ${}",
                    b["login"].as_str().unwrap_or(""),
                    b["balance"].as_f64().unwrap_or(0.0)
                ),
                None => "Credentials missing".into(),
            };
            ok(json!({ "ok": true, "message": msg }))
        }
        Some("ai") => {
            let out = ai::complete(ai::Ask {
                prompt: "Reply with the single word OK.",
                max_tokens: Some(20),
                ..Default::default()
            })
            .await?;
            let short: String = out.trim().chars().take(50).collect();
            ok(json!({ "ok": true, "message": format!("AI replied: {short}") }))
        }
        _ => ok(json!({ "ok": false, "message": "unknown" })),
    }
}

async fn settings_defaults(_r: Req) -> ApiResult {
    ok(settings::defaults())
}

/* locations */

async fn locations(r: Req) -> ApiResult {
    let engine = r.q_or("engine", "google").to_string();
    dfs::ensure_locations(&engine).await?;
    let q = r.q_or("q", "");
    if r.q("countries").is_some_and(|s| !s.is_empty()) {
        return ok(json!(db::all(
            "SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine=? AND location_type='Country' AND location_name LIKE ? ORDER BY location_name LIMIT 50",
            params![engine, format!("%{q}%")],
        )?));
    }
    ok(json!(dfs::search_locations(q, &engine, 25)?))
}

async fn languages(r: Req) -> ApiResult {
    let engine = r.q_or("engine", "google").to_string();
    dfs::ensure_locations(&engine).await?;
    ok(json!(dfs::list_languages(&engine)?))
}

/* desktop links */

/// Whether this server runs inside the desktop app (the UI then routes external links to `/api/open-url`).
async fn app_info(_r: Req) -> ApiResult {
    ok(json!({ "desktop": crate::DESKTOP.load(std::sync::atomic::Ordering::Relaxed) }))
}

/// Which URLs `/api/open-url` hands to the system browser.
pub fn openable(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https" | "mailto"))
}

/// Open a link in the user's default browser. Desktop app only; the custom header makes browsers send a CORS
/// preflight, which this server never approves, so other websites cannot call it.
async fn open_url(r: Req) -> ApiResult {
    if !crate::DESKTOP.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(crate::api::ApiError::new(
            400,
            "Opening links is only available in the desktop app",
        ));
    }
    if r.headers
        .get("x-serpwhale-open")
        .and_then(|v| v.to_str().ok())
        != Some("1")
    {
        return Err(crate::api::ApiError::new(
            403,
            "Missing x-serpwhale-open header",
        ));
    }
    let url = r.b_nn("url", "");
    if !openable(&url) {
        return Err(anyhow!("Only http, https and mailto links can be opened").into());
    }
    open::that_detached(&url).map_err(|e| anyhow!("Could not open the browser: {e}"))?;
    ok(json!({ "opened": true }))
}

/* reports */

async fn reports_list(r: Req) -> ApiResult {
    let list: Vec<Value> = reports::list(r.ws, r.q_or("tool", ""))?
        .into_iter()
        .map(reports::decoded)
        .collect();
    ok(json!(list))
}

async fn report_get(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let Some(rep) = reports::get(id)? else {
        return Err(anyhow!("Report not found").into());
    };
    let kinds = r.q("kinds").filter(|s| !s.is_empty());
    let with_items = r.q("items") != Some("0");
    let mut by_kind = Map::new();
    if let Some(ks) = kinds {
        for k in ks.split(',') {
            by_kind.insert(k.to_string(), json!(reports::get_items(id, Some(k))?));
        }
    }
    let items = if with_items && kinds.is_none() {
        reports::get_items(id, r.q("kind"))?
    } else {
        vec![]
    };
    let mut out = reports::decoded(rep);
    out["items"] = json!(items);
    out["byKind"] = Value::Object(by_kind);
    ok(out)
}

async fn report_delete(Path(id): Path<String>, _r: Req) -> ApiResult {
    reports::delete(id_of(&id))?;
    ok(json!({ "ok": true }))
}

async fn report_patch(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    if truthy(r.b("cancel")) {
        reports::cancel(id)?;
    }
    let mut patch: Vec<(&str, Value)> = vec![];
    if truthy(r.b("name")) {
        patch.push(("name", r.b("name").clone()));
    }
    if truthy(r.b("tags")) {
        patch.push(("tags", r.b("tags").clone()));
    }
    if !patch.is_empty() {
        reports::update(id, &patch)?;
    }
    ok(json!({ "ok": true }))
}

/* task monitor */

const ATTENTION: &str = "state IN ('failed','rejected','expired') OR (state='ready' AND updated_at < datetime('now','-15 minutes'))";

async fn task_monitor(r: Req) -> ApiResult {
    let mut counts = Map::new();
    for row in db::all("SELECT state, COUNT(*) c FROM dfs_tasks GROUP BY state", [])? {
        counts.insert(
            row["state"].as_str().unwrap_or("").to_string(),
            row["c"].clone(),
        );
    }
    let oldest = db::get(
        "SELECT MIN(created_at) d FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation')",
        [],
    )?
    .map(|v| v["d"].clone())
    .unwrap_or(Value::Null);
    let recovery = db::int(
        "SELECT COUNT(*) c FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation') AND created_at < datetime('now','-1 day')",
        [],
    )?;
    let attention = db::int(
        &format!("SELECT COUNT(*) c FROM dfs_tasks WHERE {ATTENTION}"),
        [],
    )?;
    let cond = if r.q_or("mode", "attention") == "attention" {
        ATTENTION
    } else {
        "state <> 'imported'"
    };
    let tasks = db::all(
        &format!(
            "SELECT id, endpoint, collector, tool, owner_type, owner_id, keyword, state, error, cost, attempts, created_at, updated_at FROM dfs_tasks WHERE {cond} ORDER BY created_at DESC LIMIT 500"
        ),
        [],
    )?;
    let mut collectors = vec![];
    for (c, _) in dfs::COLLECTORS {
        collectors.push(json!({
            "collector": c,
            "active": db::int("SELECT COUNT(*) c FROM dfs_tasks WHERE collector=? AND state IN ('waiting','needs_confirmation','ready')", params![c])?,
            "imported": db::int("SELECT COUNT(*) c FROM dfs_tasks WHERE collector=? AND state='imported'", params![c])?,
            "last_check": db::text("SELECT MAX(updated_at) d FROM dfs_tasks WHERE collector=?", params![c])?,
        }));
    }
    let retired = db::get(
        "SELECT COUNT(*) c FROM dfs_tasks WHERE state='imported'",
        [],
    )?;
    let logs = db::all(
        "SELECT * FROM api_log WHERE tool='task-monitor' ORDER BY id DESC LIMIT 30",
        [],
    )?;
    ok(
        json!({ "counts": counts, "oldest": oldest, "recovery": recovery, "attention": attention, "tasks": tasks, "collectors": collectors, "retired": retired, "logs": logs }),
    )
}

async fn task_monitor_post(r: Req) -> ApiResult {
    match r.b_str("action") {
        Some("collect") => ok(json!({ "imported": dfs::collect_tasks().await? })),
        Some("export_retired") => ok(json!(db::all(
            "SELECT * FROM dfs_tasks WHERE state='imported'",
            []
        )?)),
        _ => Err(anyhow!("Unknown action").into()),
    }
}

/* dashboard */

async fn dashboard(r: Req) -> ApiResult {
    let ws = r.ws;
    let configured = dfs::configured();
    let (mut balance, mut balance_error) = (Value::Null, Value::Null);
    if configured {
        match dfs::get_balance().await {
            Ok(b) => balance = b.unwrap_or(Value::Null),
            Err(e) => balance_error = json!(e.to_string()),
        }
    }
    let spend = db::all(
        "SELECT date(created_at) d, SUM(cost) cost, COUNT(*) calls FROM api_log WHERE created_at >= datetime('now','-30 days') GROUP BY d ORDER BY d",
        [],
    )?;
    let by_tool = db::all(
        "SELECT tool, SUM(cost) cost, COUNT(*) calls FROM api_log WHERE created_at >= datetime('now','-30 days') GROUP BY tool ORDER BY cost DESC LIMIT 15",
        [],
    )?;
    let totals = db::get(
        "SELECT SUM(cost) cost, COUNT(*) calls, SUM(cached) cached FROM api_log WHERE created_at >= datetime('now','-30 days')",
        [],
    )?;
    let tasks = db::all("SELECT state, COUNT(*) c FROM dfs_tasks GROUP BY state", [])?;
    let sum = |states: &[&str]| -> i64 {
        tasks
            .iter()
            .filter(|t| states.contains(&t["state"].as_str().unwrap_or("")))
            .map(|t| t["c"].as_i64().unwrap_or(0))
            .sum()
    };
    let ready = tasks
        .iter()
        .find(|t| t["state"] == "ready")
        .map(|t| t["c"].clone())
        .unwrap_or(json!(0));
    let recent = db::all(
        "SELECT id, tool, name, status, progress, total, cost, created_at FROM reports WHERE workspace_id=? ORDER BY created_at DESC LIMIT 12",
        params![ws],
    )?;
    let count = |t: &str| {
        db::int(
            &format!("SELECT COUNT(*) c FROM {t} WHERE workspace_id=?"),
            params![ws],
        )
    };
    let counts = json!({
        "rank_trackers": count("rank_trackers")?, "gmb_trackers": count("gmb_trackers")?, "llm_trackers": count("llm_trackers")?,
        "keyword_lists": count("keyword_lists")?, "reports": count("reports")?, "gsc": count("gsc_properties")?,
    });
    ok(json!({
        "balance": balance, "balanceError": balance_error, "spend": spend, "byTool": by_tool, "totals": totals,
        "tasks": { "needsAttention": sum(&["failed", "rejected", "expired"]), "waiting": sum(&["waiting", "needs_confirmation"]), "ready": ready },
        "recent": recent, "counts": counts, "configured": configured,
    }))
}

/* annotations */

async fn annotations_get(r: Req) -> ApiResult {
    ok(json!(db::all(
        "SELECT * FROM annotations WHERE owner_type=? AND owner_id=? ORDER BY date",
        params![r.q("type"), r.q_num("id", f64::NAN)]
    )?))
}

async fn annotations_post(r: Req) -> ApiResult {
    let t = if r.b("type").is_null() {
        json!("note")
    } else {
        r.b("type").clone()
    };
    let (_, id) = db::run(
        "INSERT INTO annotations (owner_type, owner_id, date, text, type) VALUES (?,?,?,?,?)",
        params![
            db::sql(r.b("owner_type")),
            db::sql(r.b("owner_id")),
            db::sql(r.b("date")),
            db::sql(r.b("text")),
            db::sql(&t)
        ],
    )?;
    ok(json!({ "id": id }))
}

async fn annotations_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM annotations WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::openable;

    #[test]
    fn only_web_links_open() {
        assert!(openable("https://oudhshop.co.uk/products/x?a=1"));
        assert!(openable("mailto:hi@example.com"));
        assert!(!openable("file:///etc/passwd"));
        assert!(!openable("javascript:alert(1)"));
        assert!(!openable("/relative"));
    }
}
