//! Port of src/lib/reports.ts: background report jobs with items, progress, cost and log.

use crate::db;
use anyhow::Result;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// Error text a job returns when it handed its work to the DataForSEO queue.
pub const QUEUED: &str = "__queue__";

fn jobs() -> &'static Mutex<HashMap<i64, Arc<AtomicBool>>> {
    static J: OnceLock<Mutex<HashMap<i64, Arc<AtomicBool>>>> = OnceLock::new();
    J.get_or_init(Default::default)
}

/// Called after every job ends (automations' `report_done` trigger), set once at startup.
static ON_DONE: OnceLock<fn(i64)> = OnceLock::new();
pub fn set_on_done(f: fn(i64)) {
    let _ = ON_DONE.set(f);
}

pub fn create(ws: i64, tool: &str, name: &str, config: &Value, total: i64) -> Result<i64> {
    Ok(db::run(
        "INSERT INTO reports (workspace_id, tool, name, config, status, total) VALUES (?,?,?,?,'pending',?)",
        params![ws, tool, name, config.to_string(), total],
    )?
    .1)
}

pub fn get(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM reports WHERE id=?", params![id])
}

pub fn list(ws: i64, tool: &str) -> Result<Vec<Value>> {
    db::all(
        "SELECT * FROM reports WHERE workspace_id=? AND tool=? ORDER BY created_at DESC",
        params![ws, tool],
    )
}

/// `{...r, config: j(config), summary: j(summary), tags: j(tags)}`
pub fn decoded(mut r: Value) -> Value {
    if let Some(o) = r.as_object_mut() {
        for (k, fb) in [
            ("config", json!({})),
            ("summary", json!({})),
            ("tags", json!([])),
        ] {
            let v = db::j(o.get(k).unwrap_or(&Value::Null), fb);
            o.insert(k.to_string(), v);
        }
    }
    r
}

/// `updateReport(id, patch)`: objects and arrays are stored as JSON text. Keys come from code, never requests.
pub fn update(id: i64, patch: &[(&str, Value)]) -> Result<()> {
    let mut sets = vec!["updated_at = ?".to_string()];
    let mut vals: Vec<rusqlite::types::Value> = vec![db::now_iso().into()];
    for (k, v) in patch {
        sets.push(format!("{k} = ?"));
        vals.push(match v {
            Value::Object(_) | Value::Array(_) => v.to_string().into(),
            other => db::sql(other),
        });
    }
    vals.push(id.into());
    db::run(
        &format!("UPDATE reports SET {} WHERE id = ?", sets.join(", ")),
        rusqlite::params_from_iter(vals),
    )?;
    Ok(())
}

pub fn add_cost(id: i64, cost: f64) {
    if cost != 0.0 {
        let _ = db::run(
            "UPDATE reports SET cost = cost + ? WHERE id = ?",
            params![cost, id],
        );
    }
}

pub fn append_log(id: i64, line: &str) {
    let ts = db::now_iso();
    let _ = db::run(
        "UPDATE reports SET log = substr(log || ? , -20000) WHERE id = ?",
        params![format!("[{}] {line}\n", &ts[11..]), id],
    );
}

pub fn add_items(report_id: i64, kind: &str, items: &[(Option<String>, Value)]) -> Result<()> {
    db::tx(|t| {
        let mut st = t.prepare_cached(
            "INSERT INTO report_items (report_id, kind, key, data) VALUES (?,?,?,?)",
        )?;
        for (key, data) in items {
            st.execute(params![report_id, kind, key, data.to_string()])?;
        }
        Ok(())
    })
}

pub fn upsert_item(report_id: i64, kind: &str, key: &str, data: &Value) -> Result<()> {
    match db::int(
        "SELECT id FROM report_items WHERE report_id=? AND kind=? AND key=?",
        params![report_id, kind, key],
    )? {
        0 => db::run(
            "INSERT INTO report_items (report_id, kind, key, data) VALUES (?,?,?,?)",
            params![report_id, kind, key, data.to_string()],
        )?,
        ex => db::run(
            "UPDATE report_items SET data=? WHERE id=?",
            params![data.to_string(), ex],
        )?,
    };
    Ok(())
}

/// Items as `{...data, _id, _key}`.
pub fn get_items(report_id: i64, kind: Option<&str>) -> Result<Vec<Value>> {
    let rows = match kind {
        Some(k) => db::all(
            "SELECT id, key, data FROM report_items WHERE report_id=? AND kind=? ORDER BY id",
            params![report_id, k],
        )?,
        None => db::all(
            "SELECT id, key, data FROM report_items WHERE report_id=? ORDER BY id",
            params![report_id],
        )?,
    };
    Ok(rows
        .into_iter()
        .map(|r| {
            let mut m = match db::j(&r["data"], json!({})) {
                Value::Object(o) => o,
                _ => Map::new(),
            };
            m.insert("_id".into(), r["id"].clone());
            m.insert("_key".into(), r["key"].clone());
            Value::Object(m)
        })
        .collect())
}

pub fn delete_items(report_id: i64, kind: Option<&str>) -> Result<()> {
    match kind {
        Some(k) => db::run(
            "DELETE FROM report_items WHERE report_id=? AND kind=?",
            params![report_id, k],
        )?,
        None => db::run(
            "DELETE FROM report_items WHERE report_id=?",
            params![report_id],
        )?,
    };
    Ok(())
}

pub fn delete(id: i64) -> Result<()> {
    db::run("DELETE FROM report_items WHERE report_id=?", params![id])?;
    db::run("DELETE FROM reports WHERE id=?", params![id])?;
    db::run(
        "DELETE FROM dfs_tasks WHERE owner_type LIKE 'report:%' AND owner_id=?",
        params![id],
    )?;
    Ok(())
}

pub fn is_cancelled(id: i64) -> bool {
    jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .is_some_and(|f| f.load(Ordering::Relaxed))
}

pub fn cancel(id: i64) -> Result<()> {
    let job = jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned();
    match job {
        Some(f) => f.store(true, Ordering::Relaxed),
        None => update(id, &[("status", json!("cancelled"))])?,
    }
    Ok(())
}

#[derive(Clone)]
pub struct JobCtx {
    pub id: i64,
    pub ws: i64,
    pub config: Value,
    cancel: Arc<AtomicBool>,
}

impl JobCtx {
    pub fn log(&self, s: &str) {
        append_log(self.id, s)
    }
    pub fn progress(&self, done: i64, total: Option<i64>) {
        let _ = match total {
            Some(t) => update(self.id, &[("progress", json!(done)), ("total", json!(t))]),
            None => update(self.id, &[("progress", json!(done))]),
        };
    }
    pub fn cost(&self, c: f64) {
        add_cost(self.id, c)
    }
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
}

/// Run a report job in the background. The job returns its summary (Null = `{}`).
pub fn run_job<F, Fut>(id: i64, f: F)
where
    F: FnOnce(JobCtx) -> Fut + Send + 'static,
    Fut: Future<Output = Result<Value>> + Send + 'static,
{
    let Ok(Some(report)) = get(id) else { return };
    let flag = Arc::new(AtomicBool::new(false));
    jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, flag.clone());
    let _ = update(id, &[("status", json!("running")), ("error", Value::Null)]);
    let ctx = JobCtx {
        id,
        ws: report["workspace_id"].as_i64().unwrap_or(1),
        config: db::j(&report["config"], json!({})),
        cancel: flag,
    };
    tokio::spawn(async move {
        let out = f(ctx).await;
        let queued = matches!(&out, Err(e) if e.to_string() == QUEUED);
        if !queued {
            match out {
                Ok(summary) => {
                    if is_cancelled(id) {
                        let _ = update(id, &[("status", json!("cancelled"))]);
                        append_log(id, "Cancelled.");
                    } else {
                        let summary = if summary.is_null() {
                            json!({})
                        } else {
                            summary
                        };
                        let _ = update(id, &[("status", json!("done")), ("summary", summary)]);
                        append_log(id, "Done.");
                    }
                }
                Err(e) => {
                    let _ = update(
                        id,
                        &[("status", json!("error")), ("error", json!(e.to_string()))],
                    );
                    append_log(id, &format!("Error: {e}"));
                }
            }
        }
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if !queued && let Some(cb) = ON_DONE.get() {
            cb(id);
        }
    });
}
