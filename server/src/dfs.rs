//! Port of src/lib/dataforseo.ts: client with cost log and cache, queued tasks, locations.

use crate::{db, settings};
use anyhow::Result;
use base64::Engine as _;
use futures::future::BoxFuture;
use rusqlite::params;
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug)]
pub struct DfsError {
    pub message: String,
    pub code: i64,
}
impl std::fmt::Display for DfsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for DfsError {}

fn err(message: impl Into<String>, code: i64) -> anyhow::Error {
    DfsError {
        message: message.into(),
        code,
    }
    .into()
}

pub fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Serpsmith/2.0")
            .connect_timeout(Duration::from_secs(30))
            .build()
            // INFALLIBLE: a builder with only these options cannot fail.
            .expect("http client")
    })
}

pub fn configured() -> bool {
    !settings::get_or_empty("dfs_login").is_empty()
        && !settings::get_or_empty("dfs_password").is_empty()
}

fn base_url() -> String {
    if let Ok(b) = std::env::var("SEO_FORGE_DFS_BASE") {
        return b.trim_end_matches('/').to_string();
    }
    if settings::get_or_empty("dfs_sandbox") == "1" {
        "https://sandbox.dataforseo.com".into()
    } else {
        "https://api.dataforseo.com".into()
    }
}

fn auth_header() -> Result<String> {
    let login = settings::get_or_empty("dfs_login");
    let password = settings::get_or_empty("dfs_password");
    if login.is_empty() || password.is_empty() {
        return Err(err(
            "DataForSEO credentials are not set. Add them in Settings → Data sources.",
            0,
        ));
    }
    Ok(format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{login}:{password}"))
    ))
}

#[derive(Default, Clone)]
pub struct Opts {
    pub tool: Option<String>,
    pub cache_sec: Option<i64>,
    pub workspace_id: Option<i64>,
    pub no_throw: bool,
}

impl Opts {
    pub fn tool(t: &str) -> Self {
        Opts {
            tool: Some(t.to_string()),
            ..Default::default()
        }
    }
    pub fn cache(mut self, s: i64) -> Self {
        self.cache_sec = Some(s);
        self
    }
    pub fn ws(mut self, ws: i64) -> Self {
        self.workspace_id = Some(ws);
        self
    }
    pub fn no_throw(mut self) -> Self {
        self.no_throw = true;
        self
    }
}

fn hash_key(path: &str, body: Option<&Value>) -> String {
    let b = body.map(|b| b.to_string()).unwrap_or_else(|| "null".into());
    let mut h = Sha1::new();
    h.update(path.as_bytes());
    h.update(b.as_bytes());
    format!("dfs:{}", hex::encode(h.finalize()))
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn cache_get(key: &str) -> Option<Value> {
    let row = db::get(
        "SELECT value, expires_at FROM cache WHERE key = ?",
        params![key],
    )
    .ok()??;
    if row["expires_at"].as_i64().unwrap_or(0) < now_ms() {
        let _ = db::run("DELETE FROM cache WHERE key = ?", params![key]);
        return None;
    }
    serde_json::from_str(row["value"].as_str()?).ok()
}

pub fn cache_set(key: &str, value: &Value, ttl_sec: i64) {
    let _ = db::run(
        "INSERT INTO cache (key, value, expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at",
        params![key, value.to_string(), now_ms() + ttl_sec * 1000],
    );
}

#[allow(clippy::too_many_arguments)]
pub fn log_api(
    tool: Option<&str>,
    path: &str,
    cost: f64,
    status: i64,
    duration_ms: i64,
    cached: bool,
    error: Option<&str>,
    ws: Option<i64>,
) {
    let _ = db::run(
        "INSERT INTO api_log (workspace_id, tool, path, cost, status, duration_ms, cached, error) VALUES (?,?,?,?,?,?,?,?)",
        params![
            ws,
            tool,
            path,
            cost,
            status,
            duration_ms,
            cached as i64,
            error
        ],
    );
}

fn status_of(v: &Value) -> i64 {
    v["status_code"].as_i64().unwrap_or(0)
}

/// Low-level call. `body` None = GET, Some = POST.
pub async fn call(path: &str, body: Option<Value>, opts: &Opts) -> Result<Value> {
    let is_post = body.is_some();
    let default_days = crate::util::num(&Value::String(settings::get("dfs_cache_days", "0")), 0.0);
    let cache_sec = opts.cache_sec.unwrap_or(if default_days > 0.0 && is_post {
        (default_days * 86400.0) as i64
    } else {
        0
    });
    let key = hash_key(path, body.as_ref());
    let tool = opts.tool.as_deref();
    if cache_sec > 0
        && let Some(hit) = cache_get(&key)
    {
        log_api(tool, path, 0.0, 20000, 0, true, None, opts.workspace_id);
        return Ok(hit);
    }
    let auth = auth_header()?;
    let t0 = Instant::now();
    let url = format!("{}{}", base_url(), path);
    let mut rq = if is_post {
        http().post(&url)
    } else {
        http().get(&url)
    };
    rq = rq
        .header("Authorization", auth)
        .header("Content-Type", "application/json")
        .timeout(Duration::from_secs(180));
    if let Some(b) = &body {
        rq = rq.body(b.to_string());
    }
    let ms = || t0.elapsed().as_millis() as i64;
    let res = match rq.send().await {
        Ok(r) => r,
        Err(e) => {
            log_api(
                tool,
                path,
                0.0,
                0,
                ms(),
                false,
                Some(&e.to_string()),
                opts.workspace_id,
            );
            return Err(err(format!("Network error calling DataForSEO: {e}"), 0));
        }
    };
    let http_status = res.status().as_u16() as i64;
    let text = res.text().await.unwrap_or_default();
    let json: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => {
            let short: String = text.chars().take(300).collect();
            log_api(
                tool,
                path,
                0.0,
                http_status,
                ms(),
                false,
                Some(&short),
                opts.workspace_id,
            );
            let short: String = text.chars().take(200).collect();
            return Err(err(
                format!("DataForSEO returned HTTP {http_status}: {short}"),
                http_status,
            ));
        }
    };
    let code = status_of(&json);
    let msg = json["status_message"].as_str().unwrap_or("").to_string();
    log_api(
        tool,
        path,
        json["cost"].as_f64().unwrap_or(0.0),
        code,
        ms(),
        false,
        (code != 20000).then_some(msg.as_str()),
        opts.workspace_id,
    );
    if code != 20000 && !opts.no_throw {
        return Err(err(format!("{msg} ({code})"), code));
    }
    let tasks = json["tasks"].as_array().cloned().unwrap_or_default();
    if !opts.no_throw && tasks.len() == 1 {
        let t = &tasks[0];
        let c = status_of(t);
        if c != 20000 && c != 20100 && c != 40602 {
            return Err(err(
                format!("{} ({c})", t["status_message"].as_str().unwrap_or("")),
                c,
            ));
        }
    }
    if cache_sec > 0 && tasks.iter().all(|t| status_of(t) == 20000) {
        cache_set(&key, &json, cache_sec);
    }
    Ok(json)
}

/// POST one task; first result object (or Null), task cost, the task.
pub async fn one(path: &str, task: Value, opts: &Opts) -> Result<(Value, f64, Value)> {
    let r = call(path, Some(json!([task])), opts).await?;
    let t = r["tasks"][0].clone();
    Ok((t["result"][0].clone(), t["cost"].as_f64().unwrap_or(0.0), t))
}

/// POST one task; the whole result array.
pub async fn results(path: &str, task: Value, opts: &Opts) -> Result<(Vec<Value>, f64, Value)> {
    let r = call(path, Some(json!([task])), opts).await?;
    let t = r["tasks"][0].clone();
    Ok((
        t["result"].as_array().cloned().unwrap_or_default(),
        t["cost"].as_f64().unwrap_or(0.0),
        t,
    ))
}

pub async fn get_balance() -> Result<Option<Value>> {
    if !configured() {
        return Ok(None);
    }
    let r = call(
        "/v3/appendix/user_data",
        None,
        &Opts::tool("dashboard").cache(300),
    )
    .await?;
    let res = &r["tasks"][0]["result"][0];
    Ok(Some(json!({
        "balance": db::num(res["money"]["balance"].as_f64().unwrap_or(0.0)),
        "login": res["login"].as_str().unwrap_or(""),
    })))
}

/* ---------------- queued tasks ---------------- */

pub struct Collector {
    pub base: &'static str,
    pub get_prefix: &'static str,
}

pub const COLLECTORS: &[(&str, Collector)] = &[
    (
        "organic_serp",
        Collector {
            base: "/v3/serp/google/organic",
            get_prefix: "/v3/serp/google/organic/task_get/advanced/",
        },
    ),
    (
        "google_maps",
        Collector {
            base: "/v3/serp/google/maps",
            get_prefix: "/v3/serp/google/maps/task_get/advanced/",
        },
    ),
    (
        "ai_mode",
        Collector {
            base: "/v3/serp/google/ai_mode",
            get_prefix: "/v3/serp/google/ai_mode/task_get/advanced/",
        },
    ),
    (
        "chat_gpt",
        Collector {
            base: "/v3/ai_optimization/chat_gpt/llm_responses",
            get_prefix: "/v3/ai_optimization/chat_gpt/llm_responses/task_get/",
        },
    ),
    (
        "business_reviews",
        Collector {
            base: "/v3/business_data/google/reviews",
            get_prefix: "/v3/business_data/google/reviews/task_get/",
        },
    ),
];

pub fn collector(name: &str) -> Option<&'static Collector> {
    COLLECTORS.iter().find(|(n, _)| *n == name).map(|(_, c)| c)
}

pub struct TaskMeta<'a> {
    pub tool: &'a str,
    pub owner_type: &'a str,
    pub owner_id: i64,
    pub keyword_of: Option<&'a (dyn Fn(&Value) -> String + Sync)>,
}

/// JS `String(task.keyword ?? task.user_prompt ?? "")`.
fn default_keyword(item: &Value) -> String {
    let v = if !item["keyword"].is_null() {
        &item["keyword"]
    } else {
        &item["user_prompt"]
    };
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Post tasks to a queue; returns stored ids in input order (None for rejected).
pub async fn task_post(
    collector_name: &str,
    tasks: &[Value],
    meta: TaskMeta<'_>,
) -> Result<Vec<Option<String>>> {
    let c = collector(collector_name)
        .ok_or_else(|| anyhow::anyhow!("Unknown collector {collector_name}"))?;
    let mut ids = Vec::new();
    for batch in tasks.chunks(100) {
        let r = call(
            &format!("{}/task_post", c.base),
            Some(Value::Array(batch.to_vec())),
            &Opts::tool(meta.tool).cache(0).no_throw(),
        )
        .await?;
        for (k, item) in batch.iter().enumerate() {
            let kw = match meta.keyword_of {
                Some(f) => f(item),
                None => default_keyword(item),
            };
            match r["tasks"]
                .get(k)
                .filter(|t| matches!(status_of(t), 20100 | 20000))
            {
                Some(t) => {
                    let id = t["id"].as_str().unwrap_or("").to_string();
                    db::run(
                        "INSERT INTO dfs_tasks (id, endpoint, collector, tool, owner_type, owner_id, keyword, state, payload, cost) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        params![
                            id,
                            c.base,
                            collector_name,
                            meta.tool,
                            meta.owner_type,
                            meta.owner_id,
                            kw,
                            "waiting",
                            item.to_string(),
                            t["cost"].as_f64().unwrap_or(0.0)
                        ],
                    )?;
                    ids.push(Some(id));
                }
                None => {
                    let fake = format!("rejected-{}", uuid::Uuid::new_v4());
                    let e = r["tasks"]
                        .get(k)
                        .map(|t| {
                            format!(
                                "{} ({})",
                                t["status_message"].as_str().unwrap_or(""),
                                status_of(t)
                            )
                        })
                        .unwrap_or_else(|| "no response".into());
                    db::run(
                        "INSERT INTO dfs_tasks (id, endpoint, collector, tool, owner_type, owner_id, keyword, state, payload, error, cost) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        params![
                            fake,
                            c.base,
                            collector_name,
                            meta.tool,
                            meta.owner_type,
                            meta.owner_id,
                            kw,
                            "rejected",
                            item.to_string(),
                            e,
                            0
                        ],
                    )?;
                    ids.push(None);
                }
            }
        }
    }
    Ok(ids)
}

pub type TaskHandler = fn(Value, Option<Value>) -> BoxFuture<'static, Result<()>>;

fn handlers() -> &'static RwLock<HashMap<String, TaskHandler>> {
    static H: OnceLock<RwLock<HashMap<String, TaskHandler>>> = OnceLock::new();
    H.get_or_init(Default::default)
}

pub fn register_task_handler(owner_type: &str, f: TaskHandler) {
    handlers()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .insert(owner_type.to_string(), f);
}

fn parse_sqlite_time(s: &str) -> Option<i64> {
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|d| d.and_utc().timestamp_millis())
}

async fn fetch_one(c: &Collector, t: &Value) -> Result<()> {
    let id = t["id"].as_str().unwrap_or("");
    db::run(
        "UPDATE dfs_tasks SET attempts = attempts + 1, updated_at = ? WHERE id = ?",
        params![db::now_iso(), id],
    )?;
    let r = call(
        &format!("{}{}", c.get_prefix, id),
        None,
        &Opts::tool("task-monitor").cache(0).no_throw(),
    )
    .await?;
    let Some(task) = r["tasks"].get(0) else {
        return Ok(());
    };
    let code = status_of(task);
    let msg = task["status_message"].as_str().unwrap_or("");
    if code == 20000 {
        let result = task["result"].get(0).cloned().unwrap_or(Value::Null);
        let cost = task["cost"]
            .as_f64()
            .or_else(|| t["cost"].as_f64())
            .unwrap_or(0.0);
        db::run(
            "UPDATE dfs_tasks SET state='ready', result=?, cost=?, updated_at=? WHERE id=?",
            params![result.to_string(), cost, db::now_iso(), id],
        )?;
    } else if matches!(code, 40401 | 40402 | 40100) {
        if t["attempts"].as_i64().unwrap_or(0) > 300 {
            db::run(
                "UPDATE dfs_tasks SET state='expired', error=?, updated_at=? WHERE id=?",
                params![msg, db::now_iso(), id],
            )?;
        }
    } else if code >= 40000 {
        db::run(
            "UPDATE dfs_tasks SET state='failed', error=?, updated_at=? WHERE id=?",
            params![format!("{msg} ({code})"), db::now_iso(), id],
        )?;
    }
    Ok(())
}

async fn poll_collector(name: &str, c: &Collector) -> Result<()> {
    let ready = call(
        &format!("{}/tasks_ready", c.base),
        None,
        &Opts::tool("task-monitor").cache(0).no_throw(),
    )
    .await?;
    let mut ready_ids = std::collections::HashSet::new();
    for t in ready["tasks"].as_array().into_iter().flatten() {
        for r in t["result"].as_array().into_iter().flatten() {
            if let Some(id) = r["id"].as_str() {
                ready_ids.insert(id.to_string());
            }
        }
    }
    let mine = db::all(
        "SELECT * FROM dfs_tasks WHERE collector = ? AND state IN ('waiting','needs_confirmation')",
        params![name],
    )?;
    let now = now_ms();
    // Stale tasks (>20 min) are polled directly even if not in tasks_ready (automatic recovery).
    let to_fetch = mine.into_iter().filter(|t| {
        ready_ids.contains(t["id"].as_str().unwrap_or(""))
            || parse_sqlite_time(t["created_at"].as_str().unwrap_or(""))
                .is_some_and(|c| now - c > 20 * 60 * 1000)
    });
    for t in to_fetch.take(200) {
        if let Err(e) = fetch_one(c, &t).await {
            let _ = db::run(
                "UPDATE dfs_tasks SET error=?, updated_at=? WHERE id=?",
                params![format!("Error: {e}"), db::now_iso(), t["id"].as_str()],
            );
        }
    }
    Ok(())
}

/// Pull ready tasks from DataForSEO, store results, dispatch to owners. Returns how many were imported.
pub async fn collect_tasks() -> Result<i64> {
    if !configured() {
        return Ok(0);
    }
    let waiting = db::all(
        "SELECT collector, COUNT(*) c FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation') GROUP BY collector",
        [],
    )?;
    for w in waiting {
        let name = w["collector"].as_str().unwrap_or("").to_string();
        let Some(c) = collector(&name) else { continue };
        if let Err(e) = poll_collector(&name, c).await {
            tracing::error!("collectTasks {name}: {e}");
        }
    }
    let mut imported = 0;
    let ready = db::all(
        "SELECT * FROM dfs_tasks WHERE state IN ('ready','failed','expired') AND owner_type IS NOT NULL AND (result IS NOT NULL OR state <> 'ready')",
        [],
    )?;
    for t in ready {
        let owner = t["owner_type"].as_str().unwrap_or("").to_string();
        let h = handlers()
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&owner)
            .copied();
        let Some(h) = h else { continue };
        let id = t["id"].as_str().unwrap_or("").to_string();
        let _ = db::run(
            "UPDATE dfs_tasks SET state = CASE WHEN state='ready' THEN 'importing' ELSE state END WHERE id = ?",
            params![id],
        );
        let result = t["result"]
            .as_str()
            .and_then(|s| serde_json::from_str(s).ok());
        match h(t.clone(), result).await {
            Ok(()) => {
                db::run(
                    "UPDATE dfs_tasks SET state='imported', owner_type=NULL, updated_at=? WHERE id=?",
                    params![db::now_iso(), id],
                )?;
                imported += 1;
            }
            Err(e) => {
                let _ = db::run(
                    "UPDATE dfs_tasks SET error=?, updated_at=? WHERE id=?",
                    params![format!("Error: {e}"), db::now_iso(), id],
                );
            }
        }
    }
    db::run(
        "DELETE FROM dfs_tasks WHERE state='imported' AND created_at < datetime('now','-7 days')",
        [],
    )?;
    Ok(imported)
}

/* ---------------- locations & languages ---------------- */

const SEED_LOCATIONS: &[(i64, &str, &str)] = &[
    (2840, "United States", "US"),
    (2826, "United Kingdom", "GB"),
    (2124, "Canada", "CA"),
    (2036, "Australia", "AU"),
    (2276, "Germany", "DE"),
    (2250, "France", "FR"),
    (2724, "Spain", "ES"),
    (2380, "Italy", "IT"),
    (2528, "Netherlands", "NL"),
    (2356, "India", "IN"),
    (2050, "Bangladesh", "BD"),
    (2586, "Pakistan", "PK"),
    (2784, "United Arab Emirates", "AE"),
    (2702, "Singapore", "SG"),
    (2076, "Brazil", "BR"),
    (2484, "Mexico", "MX"),
    (2392, "Japan", "JP"),
    (2608, "Philippines", "PH"),
    (2566, "Nigeria", "NG"),
    (2710, "South Africa", "ZA"),
];
const SEED_LANGUAGES: &[(&str, &str)] = &[
    ("en", "English"),
    ("es", "Spanish"),
    ("fr", "French"),
    ("de", "German"),
    ("it", "Italian"),
    ("pt", "Portuguese"),
    ("nl", "Dutch"),
    ("ja", "Japanese"),
    ("bn", "Bengali"),
    ("hi", "Hindi"),
    ("ar", "Arabic"),
    ("ru", "Russian"),
    ("zh-CN", "Chinese (Simplified)"),
];

pub async fn ensure_locations(engine: &str) -> Result<()> {
    if db::int(
        "SELECT COUNT(*) c FROM locations WHERE engine = ?",
        params![engine],
    )? > 0
    {
        return Ok(());
    }
    if !configured() {
        // seed a small list so the UI works before credentials are configured
        return db::tx(|t| {
            for (code, name, iso) in SEED_LOCATIONS {
                t.execute(
                    "INSERT OR IGNORE INTO locations VALUES (?,?,?,?,?)",
                    params![engine, code, name, "Country", iso],
                )?;
            }
            for (code, name) in SEED_LANGUAGES {
                t.execute(
                    "INSERT OR IGNORE INTO languages VALUES (?,?,?)",
                    params![engine, code, name],
                )?;
            }
            Ok(())
        });
    }
    let r = call(
        &format!("/v3/serp/{engine}/locations"),
        None,
        &Opts::tool("locations").cache(0),
    )
    .await?;
    let rows = r["tasks"][0]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    db::tx(|t| {
        for l in &rows {
            t.execute(
                "INSERT OR REPLACE INTO locations VALUES (?,?,?,?,?)",
                params![
                    engine,
                    db::sql(&l["location_code"]),
                    db::sql(&l["location_name"]),
                    db::sql(&l["location_type"]),
                    db::sql(&l["country_iso_code"])
                ],
            )?;
        }
        Ok(())
    })?;
    let lr = call(
        &format!("/v3/serp/{engine}/languages"),
        None,
        &Opts::tool("locations").cache(0),
    )
    .await?;
    let langs = lr["tasks"][0]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    db::tx(|t| {
        for l in &langs {
            t.execute(
                "INSERT OR REPLACE INTO languages VALUES (?,?,?)",
                params![
                    engine,
                    db::sql(&l["language_code"]),
                    db::sql(&l["language_name"])
                ],
            )?;
        }
        Ok(())
    })
}

pub fn search_locations(q: &str, engine: &str, limit: i64) -> Result<Vec<Value>> {
    if q.is_empty() {
        return db::all(
            "SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine = ? AND location_type = 'Country' ORDER BY location_name LIMIT ?",
            params![engine, limit],
        );
    }
    db::all(
        "SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine = ? AND location_name LIKE ? ORDER BY CASE WHEN location_type='Country' THEN 0 ELSE 1 END, length(location_name) LIMIT ?",
        params![engine, format!("%{q}%"), limit],
    )
}

pub fn list_languages(engine: &str) -> Result<Vec<Value>> {
    db::all(
        "SELECT language_code, language_name FROM languages WHERE engine = ? ORDER BY language_name",
        params![engine],
    )
}

pub fn location_name(code: i64) -> String {
    db::text(
        "SELECT location_name FROM locations WHERE location_code = ? LIMIT 1",
        params![code],
    )
    .ok()
    .flatten()
    .unwrap_or_else(|| code.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_key_matches_node() {
        // node -e 'crypto.createHash("sha1").update("/v3/x"+JSON.stringify(null)).digest("hex")'
        assert_eq!(
            hash_key("/v3/x", None),
            format!("dfs:{}", hex::encode(Sha1::digest(b"/v3/xnull")))
        );
        assert_eq!(default_keyword(&json!({"user_prompt": "hi"})), "hi");
        assert_eq!(default_keyword(&json!({"keyword": 5})), "5");
    }
}
