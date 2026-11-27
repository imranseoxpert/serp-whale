//! Port of src/lib/scheduler.ts: a 60-second tick that collects queued tasks and runs due schedules.
//! Tools register their scheduled runners here as they are ported (stage 2).

use crate::{db, dfs};
use chrono::Timelike;
use futures::future::BoxFuture;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

pub type Runner = fn(i64) -> BoxFuture<'static, anyhow::Result<()>>;
pub type Job = fn() -> BoxFuture<'static, anyhow::Result<()>>;

fn trackers() -> &'static Mutex<Vec<(&'static str, Runner)>> {
    static T: OnceLock<Mutex<Vec<(&'static str, Runner)>>> = OnceLock::new();
    T.get_or_init(Default::default)
}
fn jobs() -> &'static Mutex<Vec<(&'static str, Job)>> {
    static J: OnceLock<Mutex<Vec<(&'static str, Job)>>> = OnceLock::new();
    J.get_or_init(Default::default)
}

/// A table with `schedule_days` / `last_run_at` (and optionally `schedule_hour`) and its runner.
pub fn register_tracker(table: &'static str, run: Runner) {
    trackers()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push((table, run));
}

/// Something that runs on every tick after the trackers (GSC sync, backups).
pub fn register_job(name: &'static str, run: Job) {
    jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push((name, run));
}

static RUNNING: AtomicBool = AtomicBool::new(false);

pub async fn tick() {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(e) = dfs::collect_tasks().await {
        tracing::error!("collect: {e}");
    }
    let hour = chrono::Utc::now().hour() as i64;
    let list = trackers().lock().unwrap_or_else(|e| e.into_inner()).clone();
    for (table, run) in list {
        let sql = format!(
            "SELECT id FROM {table} WHERE schedule_days > 0 AND (last_run_at IS NULL OR last_run_at <= datetime('now', '-' || schedule_days || ' days', '+1 hours'))"
        );
        let rows = db::all(&sql, []).unwrap_or_default();
        for r in rows {
            let id = r["id"].as_i64().unwrap_or(0);
            // ADR-012: tables without `schedule_hour` (llm_trackers, review_fetchers) run as soon as they are due.
            let sh = db::get(
                &format!("SELECT schedule_hour FROM {table} WHERE id = ?"),
                [id],
            )
            .ok()
            .flatten();
            if let Some(h) = sh.as_ref().and_then(|v| v["schedule_hour"].as_i64())
                && h != hour
            {
                continue;
            }
            // Fire and forget, like the original's un-awaited runScheduled.
            tokio::spawn(async move {
                if let Err(e) = run(id).await {
                    tracing::error!("{table} {id}: {e}");
                }
            });
        }
    }
    let list = jobs().lock().unwrap_or_else(|e| e.into_inner()).clone();
    for (name, job) in list {
        tokio::spawn(async move {
            if let Err(e) = job().await {
                tracing::error!("{name}: {e}");
            }
        });
    }
    RUNNING.store(false, Ordering::SeqCst);
}

pub fn start() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut iv = tokio::time::interval(Duration::from_secs(60));
        loop {
            iv.tick().await;
            tick().await;
        }
    });
}
