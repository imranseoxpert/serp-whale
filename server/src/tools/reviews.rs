//! Port of src/lib/tools/reviews.ts and the routes reviews(+[id]). Google reviews are queue-only.

use crate::api::{ApiResult, Req, ok};
use crate::js::{arr, or, str_or, to_fixed};
use crate::routes::core::id_of;
use crate::{db, dfs, scheduler, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::get;
use futures::future::BoxFuture;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashSet;

pub fn router() -> Router {
    Router::new()
        .route("/api/reviews", get(list_route).post(create_route))
        .route(
            "/api/reviews/{id}",
            get(get_route)
                .post(run_route)
                .patch(patch_route)
                .delete(delete_route),
        )
}

pub fn init() {
    dfs::register_task_handler("reviews", task_handler);
    scheduler::register_tracker("review_fetchers", |id| Box::pin(run_scheduled(id)));
}

pub fn get_fetcher(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM review_fetchers WHERE id=?", params![id])
}

pub fn create_fetcher(ws: i64, f: &Value) -> Result<i64> {
    let d = |k: &str, v: Value| db::sql(or(&f[k], &v));
    Ok(db::run(
        "INSERT INTO review_fetchers (workspace_id, name, keyword, place_id, cid, address, location_code, language_code, initial_depth, subsequent_depth, track_disappearing, priority, schedule_days) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![
            ws, db::sql(&f["name"]), db::sql(&f["keyword"]), db::sql(&f["place_id"]), db::sql(&f["cid"]), db::sql(&f["address"]), d("location_code", json!(2840)),
            d("language_code", json!("en")), d("initial_depth", json!(100)), d("subsequent_depth", json!(0)), d("track_disappearing", json!(0)), d("priority", json!(1)),
            d("schedule_days", json!(0))
        ],
    )?
    .1)
}

fn ceil10(x: f64) -> f64 {
    (x / 10.0).ceil() * 10.0
}

fn next_depth(f: &Value) -> Result<(f64, bool)> {
    let snaps = db::all(
        "SELECT * FROM review_snapshots WHERE fetcher_id=? AND status='completed' ORDER BY id DESC",
        params![f["id"].as_i64()],
    )?;
    let n = |k: &str| crate::js::number(&f[k]);
    if snaps.is_empty() {
        return Ok((n("initial_depth").clamp(10.0, 4490.0), true));
    }
    if util::truthy(&f["track_disappearing"]) {
        let total = crate::js::number(or(&snaps[0]["total_reviews"], &json!(100)));
        return Ok((ceil10(total + 10.0).min(4490.0), true));
    }
    if n("subsequent_depth") > 0.0 {
        return Ok((n("subsequent_depth"), false));
    }
    if snaps.len() == 1 {
        let days = if util::truthy(&f["schedule_days"]) {
            n("schedule_days")
        } else {
            7.0
        };
        return Ok((ceil10(days.max(1.0) * 3.0).max(10.0), false));
    }
    Ok((
        ceil10(crate::js::number(&snaps[0]["new_count"]) * 2.0 + 10.0).max(10.0),
        false,
    ))
}

pub async fn run_fetcher(id: i64, kind: &str) -> Result<i64> {
    let f = get_fetcher(id)?.ok_or_else(|| anyhow!("Fetcher not found"))?;
    if db::get(
        "SELECT id FROM review_snapshots WHERE fetcher_id=? AND status IN ('pending','processing')",
        params![id],
    )?
    .is_some()
    {
        bail!("A fetch is already in progress");
    }
    let (depth, full) = next_depth(&f)?;
    let (_, sid) = db::run(
        "INSERT INTO review_snapshots (fetcher_id, depth, status, type, full_list) VALUES (?,?,?,?,?)",
        params![id, depth, "pending", kind, full as i64],
    )?;
    let mut task = json!({ "depth": db::num(depth), "sort_by": "newest", "location_code": f["location_code"], "language_code": f["language_code"], "priority": f["priority"], "tag": sid.to_string() });
    if util::truthy(&f["cid"]) {
        task["cid"] = f["cid"].clone();
    } else if util::truthy(&f["place_id"]) {
        task["place_id"] = f["place_id"].clone();
    } else {
        task["keyword"] = f["keyword"].clone();
    }
    let ids = dfs::task_post(
        "business_reviews",
        &[task],
        dfs::TaskMeta {
            tool: "reviews",
            owner_type: "reviews",
            owner_id: sid,
            keyword_of: None,
        },
    )
    .await?;
    match ids.first().cloned().flatten() {
        Some(tid) => {
            db::run(
                "UPDATE review_snapshots SET status='processing', task_id=? WHERE id=?",
                params![tid, sid],
            )?;
            Ok(sid)
        }
        None => {
            db::run(
                "UPDATE review_snapshots SET status='failed' WHERE id=?",
                params![sid],
            )?;
            bail!("DataForSEO rejected the task")
        }
    }
}

async fn import_reviews(sid: i64, result: &Value, cost: f64) -> Result<()> {
    let Some(snap) = db::get("SELECT * FROM review_snapshots WHERE id=?", params![sid])? else {
        return Ok(());
    };
    let fid = snap["fetcher_id"].as_i64().unwrap_or(0);
    let items: Vec<&Value> = arr(&result["items"])
        .iter()
        .filter(|i| i["type"] == "google_reviews_search")
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let (mut new_count, mut dup, mut reinstated) = (0, 0, 0);
    let now = db::now_iso();
    for it in &items {
        let rid = if !it["review_id"].is_null() {
            crate::js::string(&it["review_id"])
        } else if !it["review_url"].is_null() {
            crate::js::string(&it["review_url"])
        } else {
            format!(
                "{}-{}",
                str_or(&it["profile_name"], "undefined"),
                str_or(&it["timestamp"], "undefined")
            )
        };
        seen.insert(rid.clone());
        let imgs: Vec<Value> = arr(&it["images"])
            .iter()
            .map(|x| x["image_url"].clone())
            .filter(util::truthy)
            .collect();
        match db::get(
            "SELECT id, status FROM reviews WHERE fetcher_id=? AND review_id=?",
            params![fid, rid],
        )? {
            Some(ex) => {
                dup += 1;
                let missing = ex["status"] == "missing";
                if missing {
                    reinstated += 1;
                }
                db::run(
                    "UPDATE reviews SET last_snapshot_id=?, status=?, owner_response=?, rating=? WHERE id=?",
                    params![
                        sid,
                        if missing { "reinstated" } else { "visible" },
                        db::sql(&it["owner_answer"]),
                        db::sql(&it["rating"]["value"]),
                        ex["id"].as_i64()
                    ],
                )?;
            }
            None => {
                new_count += 1;
                db::run(
                    "INSERT INTO reviews (fetcher_id, review_id, first_snapshot_id, last_snapshot_id, reviewer, profile_url, profile_image, local_guide, reviews_count, rating, text, timestamp, owner_response, review_url, images, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    params![
                        fid,
                        rid,
                        sid,
                        sid,
                        db::sql(&it["profile_name"]),
                        db::sql(&it["profile_url"]),
                        db::sql(&it["profile_image_url"]),
                        util::truthy(&it["local_guide"]) as i64,
                        db::sql(&it["reviews_count"]),
                        db::sql(&it["rating"]["value"]),
                        db::sql(&it["review_text"]),
                        db::sql(&it["timestamp"]),
                        db::sql(&it["owner_answer"]),
                        db::sql(&it["review_url"]),
                        Value::Array(imgs).to_string(),
                        "new"
                    ],
                )?;
            }
        }
    }
    let mut missing = 0;
    let total = result["reviews_count"].clone();
    let n_items = items.len() as f64;
    if util::truthy(&snap["full_list"])
        && !items.is_empty()
        && (total.is_null() || n_items >= crate::js::number(&total) - 1.0)
    {
        for r in db::all(
            "SELECT id, review_id FROM reviews WHERE fetcher_id=? AND status IN ('new','visible','reinstated')",
            params![fid],
        )? {
            if !seen.contains(&str_or(&r["review_id"], "")) {
                missing += 1;
                db::run(
                    "UPDATE reviews SET status='missing' WHERE id=?",
                    params![r["id"].as_i64()],
                )?;
            }
        }
    }
    db::run(
        "UPDATE review_snapshots SET status='completed', found=?, new_count=?, duplicates=?, missing=?, reinstated=?, rating=?, total_reviews=? WHERE id=?",
        params![
            items.len() as i64,
            new_count,
            dup,
            missing,
            reinstated,
            db::sql(&result["rating"]["value"]),
            db::sql(&total),
            sid
        ],
    )?;
    db::run(
        "UPDATE review_fetchers SET last_run_at=? WHERE id=?",
        params![now, fid],
    )?;
    db::log(
        "reviews",
        fid,
        &format!(
            "Snapshot #{sid}: {} found, {new_count} new, {missing} missing (${})",
            items.len(),
            to_fixed(cost, 4)
        ),
        "info",
    );
    tokio::spawn(crate::tools::automations::fire_trigger(
        "reviews_done",
        fid,
        json!({ "snapshotId": sid, "newCount": new_count }),
    ));
    Ok(())
}

fn task_handler(task: Value, result: Option<Value>) -> BoxFuture<'static, Result<()>> {
    Box::pin(async move {
        let sid = task["owner_id"].as_i64().unwrap_or(0);
        match result {
            Some(r) if !r.is_null() => {
                import_reviews(sid, &r, task["cost"].as_f64().unwrap_or(0.0)).await?
            }
            _ => {
                db::run(
                    "UPDATE review_snapshots SET status='failed' WHERE id=?",
                    params![sid],
                )?;
            }
        }
        Ok(())
    })
}

pub async fn run_scheduled(id: i64) -> Result<()> {
    if let Err(e) = run_fetcher(id, "scheduled").await {
        db::log(
            "reviews",
            id,
            &format!("Scheduled fetch skipped: {e}"),
            "warn",
        );
    }
    Ok(())
}

pub fn fetcher_detail(id: i64) -> Result<Value> {
    let mut out = Map::new();
    crate::js::put(&mut out, "fetcher", get_fetcher(id)?);
    out.insert(
        "snapshots".into(),
        json!(db::all(
            "SELECT * FROM review_snapshots WHERE fetcher_id=? ORDER BY id DESC",
            params![id]
        )?),
    );
    let reviews: Vec<Value> = db::all(
        "SELECT * FROM reviews WHERE fetcher_id=? ORDER BY timestamp DESC",
        params![id],
    )?
    .into_iter()
    .map(|mut r| {
        r["images"] = db::j(&r["images"], json!([]));
        r
    })
    .collect();
    out.insert("reviews".into(), json!(reviews));
    out.insert("logs".into(), json!(db::all("SELECT * FROM run_logs WHERE owner_type='reviews' AND owner_id=? ORDER BY id DESC LIMIT 30", params![id])?));
    Ok(Value::Object(out))
}

async fn list_route(r: Req) -> ApiResult {
    ok(json!(db::all(
        "SELECT f.*, (SELECT COUNT(*) FROM review_snapshots s WHERE s.fetcher_id=f.id) snapshots, (SELECT COUNT(*) FROM reviews r WHERE r.fetcher_id=f.id) reviews, (SELECT rating FROM review_snapshots s WHERE s.fetcher_id=f.id AND status='completed' ORDER BY id DESC LIMIT 1) rating, (SELECT status FROM review_snapshots s WHERE s.fetcher_id=f.id ORDER BY id DESC LIMIT 1) last_status FROM review_fetchers f WHERE workspace_id=? ORDER BY name",
        params![r.ws]
    )?))
}

async fn create_route(r: Req) -> ApiResult {
    let mut spec = r.body.clone();
    spec["location_code"] = db::num(r.b_num("location_code", 2840.0));
    let id = create_fetcher(r.ws, &spec)?;
    if r.b("run") != &json!(false)
        && let Err(e) = run_fetcher(id, "manual").await
    {
        tracing::error!("{e}");
    }
    ok(json!({ "id": id }))
}

async fn get_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    ok(fetcher_detail(id_of(&id))?)
}

async fn run_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    ok(json!({ "snapshot": run_fetcher(id_of(&id), "manual").await? }))
}

async fn patch_route(Path(id): Path<String>, r: Req) -> ApiResult {
    const ALLOWED: &[&str] = &[
        "name",
        "initial_depth",
        "subsequent_depth",
        "track_disappearing",
        "priority",
        "schedule_days",
        "location_code",
        "language_code",
    ];
    let sets: Vec<&str> = ALLOWED
        .iter()
        .copied()
        .filter(|k| r.body.get(*k).is_some())
        .collect();
    if !sets.is_empty() {
        let mut vals: Vec<rusqlite::types::Value> = sets.iter().map(|k| db::sql(r.b(k))).collect();
        vals.push(id_of(&id).into());
        db::run(
            &format!(
                "UPDATE review_fetchers SET {} WHERE id=?",
                sets.iter()
                    .map(|k| format!("{k}=?"))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            rusqlite::params_from_iter(vals),
        )?;
    }
    ok(json!({ "ok": true }))
}

async fn delete_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    let id = id_of(&id);
    db::run("DELETE FROM reviews WHERE fetcher_id=?", params![id])?;
    db::run(
        "DELETE FROM review_snapshots WHERE fetcher_id=?",
        params![id],
    )?;
    db::run("DELETE FROM review_fetchers WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}
