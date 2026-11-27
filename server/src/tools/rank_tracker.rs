//! Port of src/lib/tools/rank-tracker.ts and the routes rank-tracker(+[id], analysis, snapshots, run,
//! export, keywords).

use crate::api::{ApiResult, Req, csv_response, ok};
use crate::js::{arr, fixed_num, or, str_or, to_fixed};
use crate::keyword_metrics::{self as km, Loc};
use crate::routes::core::id_of;
use crate::serp::{self, Serp, SerpOptions};
use crate::util::{clean_domain, matches_domain};
use crate::{db, dfs, scheduler, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::{get, post};
use futures::future::BoxFuture;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashMap;

pub fn router() -> Router {
    Router::new()
        .route("/api/rank-tracker", get(list_route).post(create_route))
        .route(
            "/api/rank-tracker/{id}",
            get(get_route).patch(patch_route).delete(delete_route),
        )
        .route("/api/rank-tracker/{id}/analysis", get(analysis_route))
        .route(
            "/api/rank-tracker/{id}/snapshots",
            get(snapshots_route).delete(snapshot_delete),
        )
        .route("/api/rank-tracker/{id}/run", post(run_route))
        .route("/api/rank-tracker/{id}/export", get(export_route))
        .route("/api/rank-tracker/{id}/keywords", post(keywords_route))
}

pub fn init() {
    dfs::register_task_handler("rank-tracker", task_handler);
    scheduler::register_tracker("rank_trackers", |id| Box::pin(run_scheduled(id)));
}

const CTR: [f64; 10] = [0.28, 0.15, 0.11, 0.08, 0.07, 0.05, 0.04, 0.03, 0.03, 0.02];

pub fn ctr_weight(pos: Option<i64>) -> f64 {
    match pos {
        Some(p) if (1..=10).contains(&p) => CTR[(p - 1) as usize],
        Some(p) if (1..=20).contains(&p) => 0.01,
        _ => 0.0,
    }
}

/// A JSON position (null or 0 → None).
fn pos(v: &Value) -> Option<i64> {
    v.as_f64().filter(|p| *p != 0.0).map(|p| p as i64)
}

pub fn get_tracker(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM rank_trackers WHERE id=?", params![id])
}

pub fn tracker_keywords(id: i64, only_enabled: bool) -> Result<Vec<Value>> {
    db::all(
        &format!(
            "SELECT * FROM rank_keywords WHERE tracker_id=? {} ORDER BY keyword",
            if only_enabled { "AND enabled=1" } else { "" }
        ),
        params![id],
    )
}

pub fn snapshots(id: i64) -> Result<Vec<Value>> {
    db::all(
        "SELECT * FROM rank_snapshots WHERE tracker_id=? ORDER BY created_at",
        params![id],
    )
}

/// `t.x ?? d`
fn nn<'a>(t: &'a Value, k: &str, d: &'a Value) -> &'a Value {
    or(&t[k], d)
}

pub fn create_tracker(ws: i64, t: &Value) -> Result<i64> {
    let domain = clean_domain(&str_or(&t["domain"], "undefined"));
    let name = if util::truthy(&t["name"]) {
        crate::js::string(&t["name"])
    } else {
        domain.clone()
    };
    let business = if util::truthy(&t["business_name"]) {
        db::sql(&t["business_name"])
    } else {
        rusqlite::types::Value::Null
    };
    let p: Vec<rusqlite::types::Value> = vec![
        ws.into(),
        name.into(),
        domain.into(),
        db::sql(nn(t, "include_subdomains", &json!(1))),
        db::sql(nn(t, "engine", &json!("google"))),
        db::sql(nn(t, "location_code", &json!(2840))),
        db::sql(nn(t, "location_name", &json!("United States"))),
        db::sql(nn(t, "language_code", &json!("en"))),
        db::sql(nn(t, "device", &json!("desktop"))),
        db::sql(nn(t, "depth", &json!(100))),
        business,
        db::sql(nn(t, "paa_depth", &json!(0))),
        db::sql(nn(t, "track_pixels", &json!(0))),
        db::sql(nn(t, "priority", &json!(1))),
        db::sql(nn(t, "mode", &json!("live"))),
        db::sql(nn(t, "competitors", &json!("[]"))),
        db::sql(nn(t, "schedule_days", &json!(0))),
        db::sql(nn(t, "schedule_hour", &json!(6))),
        db::sql(nn(t, "schedule_weekdays", &json!("[]"))),
        db::sql(nn(t, "timezone", &json!("UTC"))),
        db::sql(nn(t, "tags", &json!("[]"))),
        db::sql(&t["ga4_property"]),
    ];
    let (_, id) = db::run(
        "INSERT INTO rank_trackers (workspace_id, name, domain, include_subdomains, engine, location_code, location_name, language_code, device, depth, business_name, paa_depth, track_pixels, priority, mode, competitors, schedule_days, schedule_hour, schedule_weekdays, timezone, tags, ga4_property) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        rusqlite::params_from_iter(p),
    )?;
    let kws: Vec<String> = arr(&t["keywords"]).iter().map(crate::js::string).collect();
    if !kws.is_empty() {
        add_keywords(id, &kws, &[])?;
    }
    Ok(id)
}

const UPDATABLE: &[&str] = &[
    "name",
    "domain",
    "include_subdomains",
    "location_code",
    "location_name",
    "language_code",
    "device",
    "business_name",
    "paa_depth",
    "track_pixels",
    "priority",
    "mode",
    "competitors",
    "schedule_days",
    "schedule_hour",
    "schedule_weekdays",
    "timezone",
    "tags",
    "ga4_property",
    "depth",
];

/// Objects and arrays are stored as JSON text; `null` too when `null_json` (`typeof null === "object"`).
pub fn as_column(v: &Value, null_json: bool) -> rusqlite::types::Value {
    match v {
        Value::Object(_) | Value::Array(_) => v.to_string().into(),
        Value::Null if null_json => v.to_string().into(),
        other => db::sql(other),
    }
}

pub fn update_tracker(
    table: &str,
    allowed: &[&str],
    id: i64,
    patch: &Value,
    null_json: bool,
) -> Result<()> {
    let mut sets = Vec::new();
    let mut vals: Vec<rusqlite::types::Value> = Vec::new();
    for k in allowed {
        if let Some(v) = patch.get(*k) {
            sets.push(format!("{k}=?"));
            vals.push(as_column(v, null_json));
        }
    }
    if sets.is_empty() {
        return Ok(());
    }
    vals.push(id.into());
    db::run(
        &format!("UPDATE {table} SET {} WHERE id=?", sets.join(",")),
        rusqlite::params_from_iter(vals),
    )?;
    Ok(())
}

pub fn delete_tracker(id: i64) -> Result<()> {
    db::run(
        "DELETE FROM rank_results WHERE snapshot_id IN (SELECT id FROM rank_snapshots WHERE tracker_id=?)",
        params![id],
    )?;
    db::run("DELETE FROM rank_snapshots WHERE tracker_id=?", params![id])?;
    db::run("DELETE FROM rank_keywords WHERE tracker_id=?", params![id])?;
    db::run(
        "DELETE FROM annotations WHERE owner_type='rank_tracker' AND owner_id=?",
        params![id],
    )?;
    db::run("DELETE FROM rank_trackers WHERE id=?", params![id])?;
    Ok(())
}

pub fn clone_tracker(id: i64, name: Option<&Value>) -> Result<i64> {
    let t = get_tracker(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'name')"))?;
    let kws = tracker_keywords(id, false)?;
    let mut spec = t.clone();
    spec["name"] = match name.filter(|v| !v.is_null()) {
        Some(n) => n.clone(),
        None => json!(format!("{} (copy)", str_or(&t["name"], ""))),
    };
    spec["keywords"] = json!(kws.iter().map(|k| k["keyword"].clone()).collect::<Vec<_>>());
    let ws = t["workspace_id"].as_i64().unwrap_or(1);
    let nid = create_tracker(ws, &spec)?;
    for k in &kws {
        db::run(
            "UPDATE rank_keywords SET tags=?, weight=?, volume=?, cpc=?, kd=?, intent=? WHERE tracker_id=? AND keyword=?",
            params![
                db::sql(&k["tags"]),
                db::sql(&k["weight"]),
                db::sql(&k["volume"]),
                db::sql(&k["cpc"]),
                db::sql(&k["kd"]),
                db::sql(&k["intent"]),
                nid,
                db::sql(&k["keyword"])
            ],
        )?;
    }
    Ok(nid)
}

pub fn add_keywords(tracker_id: i64, keywords: &[String], tags: &[Value]) -> Result<i64> {
    let tags = Value::Array(tags.to_vec()).to_string();
    db::tx(|t| {
        let mut st = t.prepare_cached(
            "INSERT OR IGNORE INTO rank_keywords (tracker_id, keyword, tags) VALUES (?,?,?)",
        )?;
        let mut added = 0;
        for k in keywords {
            let kw = k.trim().to_lowercase();
            if !kw.is_empty() && st.execute(params![tracker_id, kw, tags])? > 0 {
                added += 1;
            }
        }
        Ok(added)
    })
}

pub fn delete_snapshot(sid: f64) -> Result<()> {
    db::run("DELETE FROM rank_results WHERE snapshot_id=?", params![sid])?;
    db::run("DELETE FROM rank_snapshots WHERE id=?", params![sid])?;
    Ok(())
}

/* ------------------------------ running ------------------------------ */

struct Analysis {
    position: Option<i64>,
    url: Option<String>,
    title: Option<String>,
    pixels_top: Value,
    local_pack_position: Value,
    paa_cited: i64,
    serp_features: String,
    competitors: String,
    top_results: String,
}

fn analyze_serp(t: &Value, s: &Serp) -> Analysis {
    let domain = str_or(&t["domain"], "");
    let subs = util::truthy(&t["include_subdomains"]);
    let mut mine: Vec<&serp::SerpItem> = s
        .organic()
        .filter(|o| {
            o.url
                .as_ref()
                .is_some_and(|u| !u.is_empty() && matches_domain(u, &domain, subs))
        })
        .collect();
    mine.sort_by_key(|o| o.position);
    let best = mine.first();
    let mut competitors = Map::new();
    for c in arr(&db::j(&t["competitors"], json!([]))) {
        let c = crate::js::string(c);
        let dom = c.split('|').next().unwrap_or("").to_string();
        let hit = s.organic().find(|o| {
            o.url
                .as_ref()
                .is_some_and(|u| !u.is_empty() && matches_domain(u, &dom, true))
        });
        competitors.insert(
            dom.trim().to_string(),
            hit.map(|h| json!({ "position": h.position, "url": h.url }))
                .unwrap_or(Value::Null),
        );
    }
    let lp = if util::truthy(&t["business_name"]) {
        let b = crate::js::string(&t["business_name"]).to_lowercase();
        s.local_pack
            .iter()
            .find(|l| str_or(&l["title"], "").to_lowercase() == b)
            .map(|l| l["position"].clone())
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let paa = s.paa.iter().any(|p| {
        p["domain"]
            .as_str()
            .is_some_and(|d| !d.is_empty() && matches_domain(d, &domain, true))
    });
    let features: Vec<&String> = s.features.iter().filter(|f| *f != "organic").collect();
    let top: Vec<Value> = s.organic().take(20).map(|o| json!({ "position": o.position, "url": o.url, "domain": o.domain, "title": o.title })).collect();
    Analysis {
        position: best.map(|b| b.position),
        url: best.and_then(|b| b.url.clone()),
        title: best.and_then(|b| b.title.clone()),
        pixels_top: best
            .and_then(|b| b.pixels_top.clone())
            .unwrap_or(Value::Null),
        local_pack_position: lp,
        paa_cited: paa as i64,
        serp_features: json!(features).to_string(),
        competitors: Value::Object(competitors).to_string(),
        top_results: Value::Array(top).to_string(),
    }
}

fn insert_result(sid: i64, kid: i64, a: &Analysis) -> Result<()> {
    db::run(
        "INSERT INTO rank_results (snapshot_id, keyword_id, position, url, title, local_pack_position, pixels_top, paa_cited, serp_features, competitors, top_results) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        params![
            sid,
            kid,
            a.position,
            a.url,
            a.title,
            db::sql(&a.local_pack_position),
            db::sql(&a.pixels_top),
            a.paa_cited,
            a.serp_features,
            a.competitors,
            a.top_results
        ],
    )?;
    Ok(())
}

async fn finish_snapshot(sid: i64) -> Result<()> {
    let s = db::get("SELECT * FROM rank_snapshots WHERE id=?", params![sid])?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'tracker_id')"))?;
    db::run(
        "UPDATE rank_snapshots SET status='done' WHERE id=?",
        params![sid],
    )?;
    let tid = s["tracker_id"].as_i64().unwrap_or(0);
    db::run(
        "UPDATE rank_trackers SET last_run_at=? WHERE id=?",
        params![db::now_iso(), tid],
    )?;
    let cost = crate::js::number(&s["cost"]);
    db::log(
        "rank_tracker",
        tid,
        &format!(
            "Snapshot #{sid} finished ({}/{}, ${})",
            crate::js::string(&s["done"]),
            crate::js::string(&s["total"]),
            to_fixed(cost, 4)
        ),
        "info",
    );
    crate::tools::automations::fire_trigger("rank_tracker_done", tid, json!({ "snapshotId": sid }))
        .await;
    Ok(())
}

pub async fn run_tracker(id: i64, keyword_ids: Option<&[Value]>, kind: &str) -> Result<i64> {
    let t = get_tracker(id)?.ok_or_else(|| anyhow!("Tracker not found"))?;
    if db::get(
        "SELECT id FROM rank_snapshots WHERE tracker_id=? AND status='running'",
        params![id],
    )?
    .is_some()
    {
        bail!("A run is already in progress for this tracker");
    }
    let mut kws = tracker_keywords(id, true)?;
    if let Some(ids) = keyword_ids.filter(|i| !i.is_empty()) {
        let want: Vec<f64> = ids.iter().map(crate::js::number).collect();
        kws.retain(|k| want.contains(&crate::js::number(&k["id"])));
    }
    if kws.is_empty() {
        bail!("No enabled keywords");
    }
    let (_, sid) = db::run(
        "INSERT INTO rank_snapshots (tracker_id, status, total, type) VALUES (?,?,?,?)",
        params![id, "running", kws.len() as i64, kind],
    )?;
    let mode = str_or(&t["mode"], "live");
    db::log(
        "rank_tracker",
        id,
        &format!("Run started: {} keywords via {mode}", kws.len()),
        "info",
    );
    if mode == "queue" {
        let tasks: Vec<Value> = kws
            .iter()
            .map(|k| {
                let mut task = json!({
                    "keyword": k["keyword"], "location_code": t["location_code"], "language_code": t["language_code"], "device": t["device"], "depth": t["depth"],
                    "priority": t["priority"], "tag": format!("{sid}:{}", crate::js::string(&k["id"])),
                });
                if util::truthy(&t["paa_depth"]) {
                    task["people_also_ask_click_depth"] = t["paa_depth"].clone();
                }
                if util::truthy(&t["track_pixels"]) {
                    task["calculate_rectangles"] = json!(true);
                }
                task
            })
            .collect();
        let ids = dfs::task_post(
            "organic_serp",
            &tasks,
            dfs::TaskMeta {
                tool: "rank-tracker",
                owner_type: "rank-tracker",
                owner_id: sid,
                keyword_of: None,
            },
        )
        .await?;
        let rejected = ids.iter().filter(|x| x.is_none()).count();
        if rejected > 0 {
            db::run(
                "UPDATE rank_snapshots SET total = total - ? WHERE id=?",
                params![rejected as i64, sid],
            )?;
            db::log(
                "rank_tracker",
                id,
                &format!("{rejected} tasks rejected by DataForSEO"),
                "warn",
            );
        }
        if ids.len() == rejected {
            finish_snapshot(sid).await?;
        }
        return Ok(sid);
    }
    let opts = SerpOptions {
        location_code: t["location_code"].as_f64().map(|f| f as i64),
        language_code: t["language_code"].as_str().map(str::to_string),
        device: t["device"].as_str().map(str::to_string),
        depth: t["depth"].as_f64().map(|f| f as i64),
        paa_depth: t["paa_depth"].as_f64().map(|f| f as i64),
        calculate_rectangles: util::truthy(&t["track_pixels"]),
        engine: Some(t["engine"].as_str().unwrap_or("google").to_string()),
        tool: Some("rank-tracker".into()),
        cache_sec: Some(0),
        method: Some(if mode == "own_ip" || mode == "proxies" {
            mode.clone()
        } else {
            "dfs".into()
        }),
        ..Default::default()
    };
    let workers = if mode == "live" { 6 } else { 1 };
    tokio::spawn(async move {
        util::p_map(kws, workers, |k, _| {
            let (t, opts) = (&t, &opts);
            async move {
                let kid = k["id"].as_i64().unwrap_or(0);
                match serp::fetch(&str_or(&k["keyword"], ""), opts).await {
                    Ok(s) => {
                        let _ = insert_result(sid, kid, &analyze_serp(t, &s));
                        let _ = db::run(
                            "UPDATE rank_snapshots SET done = done + 1, cost = cost + ? WHERE id=?",
                            params![s.cost, sid],
                        );
                    }
                    Err(e) => {
                        db::log(
                            "rank_tracker",
                            id,
                            &format!("{}: {e}", str_or(&k["keyword"], "")),
                            "error",
                        );
                        let _ = db::run(
                            "UPDATE rank_snapshots SET done = done + 1 WHERE id=?",
                            params![sid],
                        );
                    }
                }
            }
        })
        .await;
        if let Err(e) = finish_snapshot(sid).await {
            db::log("rank_tracker", id, &format!("Error: {e}"), "error");
        }
    });
    Ok(sid)
}

fn task_handler(task: Value, result: Option<Value>) -> BoxFuture<'static, Result<()>> {
    Box::pin(async move {
        let sid = task["owner_id"].as_i64().unwrap_or(0);
        let Some(snap) = db::get("SELECT * FROM rank_snapshots WHERE id=?", params![sid])? else {
            return Ok(());
        };
        let Some(t) = get_tracker(snap["tracker_id"].as_i64().unwrap_or(0))? else {
            return Ok(());
        };
        let payload = db::j(&task["payload"], json!({}));
        let kid = crate::js::number(&json!(
            str_or(&payload["tag"], "").split(':').nth(1).unwrap_or("")
        ));
        let kid = if kid.is_finite() { kid as i64 } else { 0 };
        let cost = task["cost"].as_f64().unwrap_or(0.0);
        match result {
            Some(r) if !r.is_null() && kid != 0 => {
                let s = serp::resolve_google_urls(serp::normalize(&r, cost)).await;
                insert_result(sid, kid, &analyze_serp(&t, &s))?;
            }
            _ if kid != 0 => db::log(
                "rank_tracker",
                t["id"].as_i64().unwrap_or(0),
                &format!(
                    "{}: {}",
                    str_or(&task["keyword"], "null"),
                    str_or(or(&task["error"], &task["state"]), "")
                ),
                "warn",
            ),
            _ => {}
        }
        db::run(
            "UPDATE rank_snapshots SET done = done + 1, cost = cost + ? WHERE id=?",
            params![cost, sid],
        )?;
        let pending = db::int(
            "SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='rank-tracker' AND owner_id=? AND id<>? AND state IN ('waiting','needs_confirmation','ready','importing')",
            params![sid, task["id"].as_str()],
        )?;
        if pending == 0 {
            finish_snapshot(sid).await?;
        }
        Ok(())
    })
}

pub async fn run_scheduled(id: i64) -> Result<()> {
    let Some(t) = get_tracker(id)? else {
        return Ok(());
    };
    let wd = db::j(&t["schedule_weekdays"], json!([]));
    let today = chrono::Datelike::weekday(&chrono::Utc::now()).num_days_from_sunday() as f64;
    if !arr(&wd).is_empty() && !arr(&wd).iter().any(|d| crate::js::number(d) == today) {
        return Ok(());
    }
    if let Err(e) = run_tracker(id, None, "scheduled").await {
        db::log(
            "rank_tracker",
            id,
            &format!("Scheduled run skipped: {e}"),
            "warn",
        );
    }
    Ok(())
}

/* ------------------------------ analysis ------------------------------ */

fn results_for(sid: Option<i64>) -> Result<Vec<Value>> {
    match sid {
        Some(s) if s != 0 => db::all("SELECT * FROM rank_results WHERE snapshot_id=?", params![s]),
        _ => Ok(vec![]),
    }
}

fn by_kw(rs: Vec<Value>) -> HashMap<i64, Value> {
    rs.into_iter()
        .map(|r| (r["keyword_id"].as_i64().unwrap_or(0), r))
        .collect()
}

fn position_at(sid: i64, kid: i64) -> Result<Value> {
    Ok(db::get(
        "SELECT position FROM rank_results WHERE snapshot_id=? AND keyword_id=?",
        params![sid, kid],
    )?
    .map(|r| r["position"].clone())
    .unwrap_or(Value::Null))
}

pub fn overview(id: i64, from: Option<&str>, to: Option<&str>) -> Result<Value> {
    let t = get_tracker(id)?;
    let kws = tracker_keywords(id, false)?;
    let mut snaps: Vec<Value> = snapshots(id)?
        .into_iter()
        .filter(|s| s["status"] == "done" || crate::js::number(&s["done"]) > 0.0)
        .collect();
    if let Some(f) = from.filter(|s| !s.is_empty()) {
        snaps.retain(|s| str_or(&s["created_at"], "").as_str() >= f);
    }
    if let Some(tt) = to.filter(|s| !s.is_empty()) {
        let end = format!("{tt} 23:59:59");
        snaps.retain(|s| str_or(&s["created_at"], "") <= end);
    }
    let sid_of = |s: Option<&Value>| s.and_then(|s| s["id"].as_i64());
    let (last, prev, first) = (
        snaps.last(),
        if snaps.len() >= 2 {
            snaps.get(snaps.len() - 2)
        } else {
            None
        },
        snaps.first(),
    );
    let (lid, pid, fid) = (sid_of(last), sid_of(prev), sid_of(first));
    let (l_map, p_map, f_map) = (
        by_kw(results_for(lid)?),
        by_kw(results_for(pid)?),
        by_kw(results_for(fid)?),
    );
    let weight_of = |k: &Value| crate::js::number(or(&k["weight"], &json!(100)));
    let weight_sum = {
        let s: f64 = kws.iter().map(weight_of).sum();
        if s == 0.0 { 1.0 } else { s }
    };
    let wmap: HashMap<i64, f64> = kws
        .iter()
        .map(|k| (k["id"].as_i64().unwrap_or(0), weight_of(k)))
        .collect();
    let mut series = Vec::new();
    for s in &snaps {
        let rs = results_for(s["id"].as_i64())?;
        let (mut wsum, mut psum, mut vis) = (0.0, 0.0, 0.0);
        let (mut top3, mut top10, mut top20, mut top100) = (0, 0, 0, 0);
        for r in &rs {
            let w = wmap
                .get(&r["keyword_id"].as_i64().unwrap_or(0))
                .copied()
                .unwrap_or(100.0);
            if w == 0.0 {
                continue;
            }
            let p = pos(&r["position"]);
            wsum += w;
            psum += p.map(|x| x as f64).unwrap_or(101.0) * w;
            vis += ctr_weight(p) * w;
            if let Some(p) = p {
                top3 += (p <= 3) as i64;
                top10 += (p <= 10) as i64;
                top20 += (p <= 20) as i64;
                top100 += (p <= 100) as i64;
            }
        }
        series.push(json!({
            "snapshot_id": s["id"], "date": s["created_at"], "avg_position": if wsum != 0.0 { fixed_num(psum / wsum, 2) } else { Value::Null },
            "visibility": fixed_num(vis / (weight_sum * CTR[0]) * 100.0, 2), "top3": top3, "top10": top10, "top20": top20, "top100": top100, "tracked": rs.len(),
        }));
    }
    let hist_snaps: Vec<i64> = snaps
        .iter()
        .rev()
        .take(30)
        .rev()
        .filter_map(|s| s["id"].as_i64())
        .collect();
    let mut rows = Vec::new();
    for k in &kws {
        let kid = k["id"].as_i64().unwrap_or(0);
        let (l, p, f) = (l_map.get(&kid), p_map.get(&kid), f_map.get(&kid));
        let position = l.map(|r| r["position"].clone()).unwrap_or(Value::Null);
        let prev_pos = p.map(|r| r["position"].clone()).unwrap_or(Value::Null);
        let (pp, pv) = (pos(&position), pos(&prev_pos));
        let status = if l.is_none() {
            json!("–")
        } else if pp.is_some() && pv.is_none() && p.is_some() {
            json!("new")
        } else if pp.is_none() && pv.is_some() {
            json!("lost")
        } else if pp.is_none() {
            json!("100+")
        } else {
            Value::Null
        };
        let mut hist = Vec::new();
        for sid in &hist_snaps {
            hist.push(position_at(*sid, kid)?);
        }
        let pixels = l.map(|r| r["pixels_top"].clone()).unwrap_or(Value::Null);
        let prev_pixels = p.map(|r| r["pixels_top"].clone()).unwrap_or(Value::Null);
        let pixels_diff = if !pixels.is_null() && !prev_pixels.is_null() {
            db::num(crate::js::number(&prev_pixels) - crate::js::number(&pixels))
        } else {
            Value::Null
        };
        let mut row = json!({
            "id": k["id"], "keyword": k["keyword"], "tags": db::j(&k["tags"], json!([])), "weight": k["weight"], "volume": k["volume"], "cpc": k["cpc"], "kd": k["kd"],
            "intent": k["intent"], "enabled": util::truthy(&k["enabled"]), "position": position, "prev_position": prev_pos,
            "diff": match (pp, pv) { (Some(a), Some(b)) => json!(b - a), _ => Value::Null },
            "start_position": f.map(|r| r["position"].clone()).unwrap_or(Value::Null), "url": l.map(|r| r["url"].clone()).unwrap_or(Value::Null),
            "title": l.map(|r| r["title"].clone()).unwrap_or(Value::Null), "status": status, "local_pack": l.map(|r| r["local_pack_position"].clone()).unwrap_or(Value::Null),
            "pixels": pixels, "pixels_diff": pixels_diff, "paa": l.is_some_and(|r| util::truthy(&r["paa_cited"])),
            "sf": db::j(&l.map(|r| r["serp_features"].clone()).unwrap_or(json!("[]")), json!([])),
            "competitors": db::j(&l.map(|r| r["competitors"].clone()).unwrap_or(json!("{}")), json!({})), "history": hist,
        });
        if last.is_some() {
            row["stale"] = json!(l.is_none());
        }
        rows.push(row);
    }
    let dist = {
        let rs = results_for(lid)?;
        let pm = by_kw(results_for(pid)?);
        let (mut top3, mut top10, mut top20, mut top100, mut nw, mut lost, mut up, mut down) =
            (0, 0, 0, 0, 0, 0, 0, 0);
        for r in &rs {
            let rp = pos(&r["position"]);
            let ppos = pm
                .get(&r["keyword_id"].as_i64().unwrap_or(0))
                .and_then(|x| pos(&x["position"]));
            if let Some(p) = rp {
                top3 += (p <= 3) as i64;
                top10 += (p <= 10) as i64;
                top20 += (p <= 20) as i64;
                top100 += 1;
            }
            if rp.is_some() && ppos.is_none() && pid.is_some() {
                nw += 1;
            }
            if rp.is_none() && ppos.is_some() {
                lost += 1;
            }
            if let (Some(a), Some(b)) = (rp, ppos) {
                up += (a < b) as i64;
                down += (a > b) as i64;
            }
        }
        json!({ "top3": top3, "top10": top10, "top20": top20, "top100": top100, "new": nw, "lost": lost, "improved": up, "declined": down, "total": rs.len() })
    };
    let annotations = db::all(
        "SELECT * FROM annotations WHERE owner_type='rank_tracker' AND owner_id=? ORDER BY date",
        params![id],
    )?;
    let Some(mut tracker) = t else {
        bail!("Cannot read properties of undefined (reading 'competitors')")
    };
    for (k, fb) in [
        ("competitors", json!([])),
        ("tags", json!([])),
        ("schedule_weekdays", json!([])),
    ] {
        tracker[k] = db::j(&tracker[k], fb);
    }
    let running = db::get("SELECT * FROM rank_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1", params![id])?.unwrap_or(Value::Null);
    Ok(
        json!({ "tracker": tracker, "snapshots": snaps, "series": series, "rows": rows, "distribution": dist, "annotations": annotations, "running": running }),
    )
}

fn done_snapshots(id: i64) -> Result<Vec<Value>> {
    Ok(snapshots(id)?
        .into_iter()
        .filter(|s| s["status"] == "done")
        .collect())
}

pub fn pages_report(id: i64) -> Result<Value> {
    let snaps = done_snapshots(id)?;
    let Some(last) = snaps.last() else {
        return Ok(json!([]));
    };
    let prev = if snaps.len() >= 2 {
        snaps.get(snaps.len() - 2)
    } else {
        None
    };
    let l_rows = results_for(last["id"].as_i64())?;
    let p_rows = results_for(prev.and_then(|p| p["id"].as_i64()))?;
    let p_map = by_kw(p_rows.clone());
    let kws: HashMap<i64, Value> = tracker_keywords(id, false)?
        .into_iter()
        .map(|k| (k["id"].as_i64().unwrap_or(0), k))
        .collect();
    let mut pages: Vec<(String, Vec<(Value, i64, Value)>, Vec<&str>)> = Vec::new();
    let page_ix =
        |pages: &mut Vec<(String, Vec<(Value, i64, Value)>, Vec<&str>)>, url: &str| -> usize {
            match pages.iter().position(|p| p.0 == url) {
                Some(i) => i,
                None => {
                    pages.push((url.to_string(), vec![], vec![]));
                    pages.len() - 1
                }
            }
        };
    for r in &l_rows {
        let (Some(url), Some(position)) = (
            r["url"].as_str().filter(|u| !u.is_empty()),
            pos(&r["position"]),
        ) else {
            continue;
        };
        let pp = p_map.get(&r["keyword_id"].as_i64().unwrap_or(0));
        let ppos = pp.and_then(|x| pos(&x["position"]));
        let st = match (pp, ppos) {
            (None, _) | (_, None) => "new",
            (Some(p), Some(prev_pos)) => {
                if p["url"].as_str() != Some(url) {
                    "changed"
                } else if position < prev_pos {
                    "improved"
                } else if position > prev_pos {
                    "declined"
                } else {
                    "unchanged"
                }
            }
        };
        let i = page_ix(&mut pages, url);
        let kw = kws
            .get(&r["keyword_id"].as_i64().unwrap_or(0))
            .map(|k| k["keyword"].clone())
            .unwrap_or(json!(""));
        pages[i].1.push((
            kw,
            position,
            pp.map(|x| x["position"].clone()).unwrap_or(Value::Null),
        ));
        pages[i].2.push(st);
    }
    for pp in &p_rows {
        let (Some(url), Some(_)) = (
            pp["url"].as_str().filter(|u| !u.is_empty()),
            pos(&pp["position"]),
        ) else {
            continue;
        };
        let kid = pp["keyword_id"].as_i64();
        if !l_rows
            .iter()
            .any(|r| r["keyword_id"].as_i64() == kid && r["url"].as_str() == Some(url))
        {
            let i = page_ix(&mut pages, url);
            pages[i].2.push("lost");
        }
    }
    let out: Vec<Value> = pages
        .into_iter()
        .map(|(url, kws, st)| {
            let n = kws.len();
            let avg = if n > 0 { db::num(kws.iter().map(|k| k.1 as f64).sum::<f64>() / n as f64) } else { Value::Null };
            let has = |s: &str| st.contains(&s);
            let status = if has("lost") && n == 0 {
                "lost"
            } else if st.iter().all(|s| *s == "new") {
                "new"
            } else if has("improved") && !has("declined") {
                "improved"
            } else if has("declined") && !has("improved") {
                "declined"
            } else {
                "unchanged"
            };
            let list: Vec<Value> = kws.into_iter().map(|(k, p, prev)| json!({ "keyword": k, "position": p, "prev": prev })).collect();
            json!({ "url": url, "keywords": n, "avg_position": avg, "status": status, "list": list })
        })
        .collect();
    Ok(Value::Array(out))
}

pub fn competitors_discovery(
    id: i64,
    snapshot_id: Option<i64>,
    depth: f64,
    ignore: &[String],
) -> Result<Value> {
    let t = get_tracker(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'domain')"))?;
    let snaps = done_snapshots(id)?;
    let snap = match snapshot_id {
        Some(s) => snaps.iter().find(|x| x["id"].as_i64() == Some(s)).cloned(),
        None => snaps.last().cloned(),
    };
    let Some(snap) = snap else {
        return Ok(json!({ "snapshots": snaps, "rows": [] }));
    };
    let rs = results_for(snap["id"].as_i64())?;
    let ignore: std::collections::HashSet<String> =
        ignore.iter().map(|d| clean_domain(d)).collect();
    let mut m: Vec<(String, Vec<f64>, f64)> = Vec::new();
    for r in &rs {
        for it in arr(&db::j(&r["top_results"], json!([]))) {
            let p = crate::js::number(&it["position"]);
            let d = str_or(&it["domain"], "");
            if p > depth || d.is_empty() || ignore.contains(&d) {
                continue;
            }
            let ix = match m.iter().position(|x| x.0 == d) {
                Some(i) => i,
                None => {
                    m.push((d.clone(), vec![], 0.0));
                    m.len() - 1
                }
            };
            m[ix].1.push(p);
            m[ix].2 += ctr_weight(Some(p as i64));
        }
    }
    let total = if rs.is_empty() { 1.0 } else { rs.len() as f64 };
    let comps = db::j(&t["competitors"], json!([]));
    let (domain, subs) = (
        str_or(&t["domain"], ""),
        util::truthy(&t["include_subdomains"]),
    );
    let mut rows: Vec<(f64, Value)> = m
        .into_iter()
        .map(|(d, ps, vis)| {
            let n = ps.len() as f64;
            let avg = ps.iter().sum::<f64>() / n;
            let sd = (ps.iter().map(|p| (p - avg).powi(2)).sum::<f64>() / n).sqrt();
            let v: f64 = to_fixed(vis / (total * CTR[0]) * 100.0, 2).parse().unwrap_or(0.0);
            let is_comp = arr(&comps).iter().any(|c| matches_domain(&d, crate::js::string(c).split('|').next().unwrap_or(""), true));
            (v, json!({ "domain": d, "keywords": ps.len(), "avg_position": fixed_num(avg, 2), "std_dev": fixed_num(sd, 2), "visibility": db::num(v), "is_me": matches_domain(&d, &domain, subs), "is_competitor": is_comp }))
        })
        .collect();
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(
        json!({ "snapshots": snaps, "snapshot": snap, "rows": rows.into_iter().map(|r| r.1).collect::<Vec<_>>() }),
    )
}

pub fn fluctuation(id: i64) -> Result<Value> {
    let snaps = done_snapshots(id)?;
    let kws = tracker_keywords(id, false)?;
    let at = |days: i64| -> Option<i64> {
        let cutoff = (chrono::Utc::now() - chrono::Duration::days(days))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
        snaps
            .iter()
            .rev()
            .find(|s| str_or(&s["created_at"], "") <= cutoff)
            .and_then(|s| s["id"].as_i64())
    };
    let last = snaps.last().and_then(|s| s["id"].as_i64());
    let first = snaps.first().and_then(|s| s["id"].as_i64());
    let (d1, d7, d30) = (at(1), at(7), at(30));
    let p = |sid: Option<i64>, kid: i64| -> Result<Option<i64>> {
        Ok(match sid {
            Some(s) if s != 0 => pos(&position_at(s, kid)?),
            _ => None,
        })
    };
    let diff = |a: Option<i64>, b: Option<i64>| match (a, b) {
        (Some(a), Some(b)) => json!(b - a),
        _ => Value::Null,
    };
    let mut out = Vec::new();
    for k in &kws {
        let kid = k["id"].as_i64().unwrap_or(0);
        let cur = p(last, kid)?;
        let start = p(first, kid)?;
        let r = db::get(
            "SELECT url, serp_features FROM rank_results WHERE snapshot_id=? AND keyword_id=?",
            params![last.unwrap_or(0), kid],
        )?;
        let sf = arr(&db::j(
            &r.as_ref()
                .map(|r| r["serp_features"].clone())
                .unwrap_or(json!("[]")),
            json!([]),
        ))
        .len();
        out.push(json!({
            "id": k["id"], "keyword": k["keyword"], "start": start, "current": cur, "sf": sf, "d1": diff(cur, p(d1, kid)?), "d7": diff(cur, p(d7, kid)?),
            "d30": diff(cur, p(d30, kid)?), "lifetime": diff(cur, start), "url": r.map(|r| r["url"].clone()).unwrap_or(Value::Null),
        }));
    }
    Ok(Value::Array(out))
}

pub fn insights(id: i64, window: usize) -> Result<Value> {
    let all = done_snapshots(id)?;
    let snaps: Vec<&Value> = all.iter().skip(all.len().saturating_sub(window)).collect();
    let kws = tracker_keywords(id, false)?;
    let mut out = Vec::new();
    let item = |k: &Value, kind: &str, detail: String| json!({ "keyword": k["keyword"], "id": k["id"], "type": kind, "detail": detail });
    for k in &kws {
        let kid = k["id"].as_i64().unwrap_or(0);
        let mut series = Vec::new();
        for s in &snaps {
            series.push(db::get(
                "SELECT position, paa_cited FROM rank_results WHERE snapshot_id=? AND keyword_id=?",
                params![s["id"].as_i64(), kid],
            )?);
        }
        let ps: Vec<f64> = series
            .iter()
            .map(|r| {
                r.as_ref()
                    .and_then(|r| pos(&r["position"]))
                    .map(|p| p as f64)
                    .unwrap_or(101.0)
            })
            .collect();
        if ps.len() >= 3 {
            let n = ps.len() as f64;
            let mx = (n - 1.0) / 2.0;
            let my = ps.iter().sum::<f64>() / n;
            let num: f64 = ps
                .iter()
                .enumerate()
                .map(|(i, p)| (i as f64 - mx) * (p - my))
                .sum();
            let den: f64 = (0..ps.len()).map(|i| (i as f64 - mx).powi(2)).sum();
            let slope = num / if den == 0.0 { 1.0 } else { den };
            let n_i = ps.len();
            if slope <= -0.5 {
                out.push(item(
                    k,
                    "trending_up",
                    format!(
                        "Improving {} positions per check over {n_i} checks",
                        to_fixed(slope.abs(), 1)
                    ),
                ));
            }
            if slope >= 0.5 {
                out.push(item(
                    k,
                    "trending_down",
                    format!(
                        "Dropping {} positions per check over {n_i} checks",
                        to_fixed(slope, 1)
                    ),
                ));
            }
            let (mut flips, mut pogo) = (0, 0);
            for i in 2..ps.len() {
                if (ps[i] - ps[i - 1]) * (ps[i - 1] - ps[i - 2]) < 0.0
                    && (ps[i] - ps[i - 1]).abs() >= 3.0
                {
                    flips += 1;
                }
                if ps[i - 2] <= 100.0 && ps[i - 1] > 100.0 && ps[i] <= 100.0 {
                    pogo += 1;
                }
            }
            if flips >= 3.max(n_i / 3) {
                out.push(item(
                    k,
                    "flickering",
                    format!("{flips} direction changes of 3+ positions"),
                ));
            }
            if pogo >= 1 {
                out.push(item(
                    k,
                    "pogo_sticking",
                    format!("Dropped out of top 100 and came back {pogo} time(s)"),
                ));
            }
        }
        if series
            .iter()
            .any(|r| r.as_ref().is_some_and(|r| util::truthy(&r["paa_cited"])))
        {
            out.push(item(
                k,
                "paa_source",
                "Your domain is cited in People Also Ask".into(),
            ));
        }
    }
    Ok(Value::Array(out))
}

pub async fn check_metrics(
    id: i64,
    keyword_ids: Option<&[Value]>,
    source: Option<&str>,
) -> Result<Value> {
    let t = get_tracker(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'location_code')"))?;
    let mut kws = tracker_keywords(id, false)?;
    if let Some(ids) = keyword_ids {
        let want: Vec<f64> = ids.iter().map(crate::js::number).collect();
        kws.retain(|k| want.contains(&crate::js::number(&k["id"])));
    }
    let src = source
        .map(str::to_string)
        .unwrap_or_else(|| settings::get("dfs_default_metrics_source", "labs"));
    let words: Vec<String> = kws.iter().map(|k| str_or(&k["keyword"], "")).collect();
    let loc = Loc {
        location_code: t["location_code"].clone(),
        language_code: t["language_code"].clone(),
        tool: Some("rank-tracker"),
        cache_sec: None,
    };
    let (map, cost) = km::fetch(&words, &src, &loc).await?;
    for k in &kws {
        if let Some(m) = map.get(&str_or(&k["keyword"], "")) {
            db::run(
                "UPDATE rank_keywords SET volume=?, cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent) WHERE id=?",
                params![
                    db::sql(&m["volume"]),
                    db::sql(&m["cpc"]),
                    db::sql(&m["kd"]),
                    db::sql(&m["intent"]),
                    db::sql(&k["id"])
                ],
            )?;
        }
    }
    db::log(
        "rank_tracker",
        id,
        &format!(
            "Keyword metrics ({src}) for {} keywords, ${}",
            kws.len(),
            to_fixed(cost, 4)
        ),
        "info",
    );
    Ok(json!({ "cost": db::num(cost), "updated": kws.len() }))
}

fn blank(v: &Value) -> Value {
    if v.is_null() { json!("") } else { v.clone() }
}

pub fn export_rows(id: i64) -> Result<Vec<Value>> {
    let ov = overview(id, None, None)?;
    let name = ov["tracker"]["name"].clone();
    Ok(arr(&ov["rows"])
        .iter()
        .map(|r| {
            let mut m = Map::new();
            m.insert("keyword".into(), r["keyword"].clone());
            m.insert(
                "tags".into(),
                json!(
                    arr(&r["tags"])
                        .iter()
                        .map(crate::js::string)
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            );
            m.insert("position".into(), blank(&r["position"]));
            m.insert("previous_position".into(), blank(&r["prev_position"]));
            m.insert("difference".into(), blank(&r["diff"]));
            m.insert("start_position".into(), blank(&r["start_position"]));
            m.insert("url".into(), blank(&r["url"]));
            for k in ["volume", "cpc", "kd", "intent"] {
                m.insert(k.into(), blank(&r[k]));
            }
            m.insert(
                "serp_features".into(),
                json!(
                    arr(&r["sf"])
                        .iter()
                        .map(crate::js::string)
                        .collect::<Vec<_>>()
                        .join("|")
                ),
            );
            m.insert("local_pack_position".into(), blank(&r["local_pack"]));
            m.insert(
                "paa_appearance".into(),
                json!(if util::truthy(&r["paa"]) { "yes" } else { "" }),
            );
            m.insert("pixels_from_top".into(), blank(&r["pixels"]));
            m.insert("pixels_diff".into(), blank(&r["pixels_diff"]));
            if let Some(c) = r["competitors"].as_object() {
                for (d, v) in c {
                    m.insert(format!("competitor_{d}"), blank(&v["position"]));
                }
            }
            m.insert("weight".into(), r["weight"].clone());
            m.insert("tracker".into(), name.clone());
            Value::Object(m)
        })
        .collect())
}

/* ------------------------------ routes ------------------------------ */

async fn list_route(r: Req) -> ApiResult {
    let rows = db::all(
        "SELECT t.*, (SELECT COUNT(*) FROM rank_keywords k WHERE k.tracker_id=t.id) keywords, (SELECT COUNT(*) FROM rank_snapshots s WHERE s.tracker_id=t.id AND s.status='done') runs, (SELECT status FROM rank_snapshots s WHERE s.tracker_id=t.id ORDER BY id DESC LIMIT 1) last_status, (SELECT done || '/' || total FROM rank_snapshots s WHERE s.tracker_id=t.id AND status='running' ORDER BY id DESC LIMIT 1) progress FROM rank_trackers t WHERE workspace_id=? ORDER BY created_at DESC",
        params![r.ws],
    )?;
    let mut out = Vec::new();
    for mut t in rows {
        let last = db::get(
            "SELECT id FROM rank_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1",
            params![t["id"].as_i64()],
        )?;
        let avg = match last {
            Some(l) => db::get(
                "SELECT AVG(COALESCE(position,101)) a, SUM(CASE WHEN position<=10 THEN 1 ELSE 0 END) top10 FROM rank_results WHERE snapshot_id=?",
                params![l["id"].as_i64()],
            )?,
            None => None,
        };
        t["tags"] = db::j(&t["tags"], json!([]));
        t["competitors"] = db::j(&t["competitors"], json!([]));
        let a = avg
            .as_ref()
            .map(|a| crate::js::number(&a["a"]))
            .unwrap_or(0.0);
        t["avg_position"] = if a != 0.0 && !a.is_nan() {
            fixed_num(a, 1)
        } else {
            Value::Null
        };
        t["top10"] = avg
            .map(|a| or(&a["top10"], &json!(0)).clone())
            .unwrap_or(json!(0));
        out.push(t);
    }
    ok(json!(out))
}

async fn create_route(r: Req) -> ApiResult {
    if !util::truthy(r.b("domain")) {
        return Err(anyhow!("Domain required").into());
    }
    let mut spec = r.body.clone();
    spec["competitors"] = json!(if r.b("competitors").is_array() {
        r.b("competitors").to_string()
    } else {
        "[]".to_string()
    });
    spec["schedule_weekdays"] = json!(or(r.b("schedule_weekdays"), &json!([])).to_string());
    spec["tags"] = json!(or(r.b("tags"), &json!([])).to_string());
    ok(json!({ "id": create_tracker(r.ws, &spec)? }))
}

async fn get_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let mut o = overview(id, r.q("from"), r.q("to"))?;
    o["logs"] = json!(db::all(
        "SELECT * FROM run_logs WHERE owner_type='rank_tracker' AND owner_id=? ORDER BY id DESC LIMIT 100",
        params![id]
    )?);
    ok(o)
}

async fn patch_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    if util::truthy(r.b("clone")) {
        return ok(json!({ "id": clone_tracker(id, r.body.get("name"))? }));
    }
    update_tracker("rank_trackers", UPDATABLE, id, &r.body, true)?;
    ok(json!({ "ok": true }))
}

async fn delete_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    delete_tracker(id_of(&id))?;
    ok(json!({ "ok": true }))
}

async fn analysis_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let num_or = |k: &str, d: f64| {
        let n = r.q_num(k, 0.0);
        if n == 0.0 { d } else { n }
    };
    match r.q("view") {
        Some("pages") => ok(pages_report(id)?),
        Some("competitors") => {
            let snap = r.q_num("snapshot", 0.0);
            let ignore: Vec<String> = r
                .q_or("ignore", "")
                .split(',')
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            ok(competitors_discovery(
                id,
                (snap != 0.0).then_some(snap as i64),
                num_or("depth", 20.0),
                &ignore,
            )?)
        }
        Some("fluctuation") => ok(fluctuation(id)?),
        Some("insights") => ok(insights(id, num_or("window", 14.0) as usize)?),
        _ => Err(anyhow!("Unknown view").into()),
    }
}

fn decode_result(mut r: Value) -> Value {
    r["serp_features"] = db::j(&r["serp_features"], json!([]));
    r["competitors"] = db::j(&r["competitors"], json!({}));
    r["top_results"] = db::j(&r["top_results"], json!([]));
    r
}

async fn snapshots_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    if let Some(kid) = r.q("keyword").filter(|s| !s.is_empty()) {
        let rows = db::all(
            "SELECT r.*, s.created_at date FROM rank_results r JOIN rank_snapshots s ON s.id=r.snapshot_id WHERE s.tracker_id=? AND r.keyword_id=? ORDER BY s.created_at",
            params![id, crate::js::number(&json!(kid))],
        )?;
        return ok(json!(
            rows.into_iter().map(decode_result).collect::<Vec<_>>()
        ));
    }
    let rows = db::all(
        "SELECT r.*, k.keyword FROM rank_results r JOIN rank_keywords k ON k.id=r.keyword_id WHERE r.snapshot_id=?",
        params![r.q_num("snapshot", f64::NAN)],
    )?;
    ok(json!(
        rows.into_iter().map(decode_result).collect::<Vec<_>>()
    ))
}

async fn snapshot_delete(Path(_id): Path<String>, r: Req) -> ApiResult {
    delete_snapshot(r.q_num("snapshot", f64::NAN))?;
    ok(json!({ "ok": true }))
}

async fn run_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let ids = r.b("keywordIds").as_array().cloned();
    let kind = if ids.as_ref().is_some_and(|i| !i.is_empty()) {
        "partial"
    } else {
        "manual"
    };
    ok(json!({ "snapshot": run_tracker(id_of(&id), ids.as_deref(), kind).await? }))
}

async fn export_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    let id = id_of(&id);
    let name = get_tracker(id)?
        .map(|t| str_or(&t["name"], "rank-tracker"))
        .unwrap_or_else(|| "rank-tracker".into());
    csv_response(
        util::to_csv(&export_rows(id)?, None),
        &format!("{name}.csv"),
    )
}

fn merged_tags(current: &Value, add: &[Value], remove: &[Value]) -> String {
    let mut tags: Vec<Value> = arr(&db::j(current, json!([]))).to_vec();
    for a in add {
        if !tags.contains(a) {
            tags.push(a.clone());
        }
    }
    tags.retain(|t| !remove.contains(t));
    Value::Array(tags).to_string()
}

async fn keywords_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let ids = arr(r.b("ids")).to_vec();
    match r.b_str("action") {
        Some("add") => {
            let kws: Vec<String> = arr(r.b("keywords")).iter().map(crate::js::string).collect();
            ok(json!({ "added": add_keywords(id, &kws, arr(r.b("add")))? }))
        }
        Some("remove") => {
            for k in &ids {
                db::run(
                    "DELETE FROM rank_results WHERE keyword_id=?",
                    params![db::sql(k)],
                )?;
                db::run(
                    "DELETE FROM rank_keywords WHERE id=? AND tracker_id=?",
                    params![db::sql(k), id],
                )?;
            }
            ok(json!({ "ok": true }))
        }
        Some("remove_by_text") => {
            let mut n = 0;
            for k in arr(r.b("keywords"))
                .iter()
                .map(|k| crate::js::string(k).trim().to_lowercase())
            {
                if let Some(row) = db::get(
                    "SELECT id FROM rank_keywords WHERE tracker_id=? AND keyword=?",
                    params![id, k],
                )? {
                    db::run(
                        "DELETE FROM rank_results WHERE keyword_id=?",
                        params![row["id"].as_i64()],
                    )?;
                    db::run(
                        "DELETE FROM rank_keywords WHERE id=?",
                        params![row["id"].as_i64()],
                    )?;
                    n += 1;
                }
            }
            ok(json!({ "removed": n }))
        }
        Some("tags") => {
            for k in &ids {
                let Some(row) = db::get(
                    "SELECT tags FROM rank_keywords WHERE id=?",
                    params![db::sql(k)],
                )?
                else {
                    continue;
                };
                db::run(
                    "UPDATE rank_keywords SET tags=? WHERE id=?",
                    params![
                        merged_tags(&row["tags"], arr(r.b("add")), arr(r.b("remove"))),
                        db::sql(k)
                    ],
                )?;
            }
            ok(json!({ "ok": true }))
        }
        Some("weight") => {
            let w = if r.b("weight").is_null() {
                100.0
            } else {
                crate::js::number(r.b("weight"))
            }
            .clamp(0.0, 1000.0);
            for k in &ids {
                db::run(
                    "UPDATE rank_keywords SET weight=? WHERE id=?",
                    params![db::sql(&db::num(w)), db::sql(k)],
                )?;
            }
            ok(json!({ "ok": true }))
        }
        Some("enable") => {
            let e = util::truthy(r.b("enabled")) as i64;
            for k in &ids {
                db::run(
                    "UPDATE rank_keywords SET enabled=? WHERE id=?",
                    params![e, db::sql(k)],
                )?;
            }
            ok(json!({ "ok": true }))
        }
        Some("metrics") => ok(check_metrics(
            id,
            r.b("ids").as_array().map(|a| a.as_slice()),
            r.b_str("source"),
        )
        .await?),
        Some("map") => {
            let mut n = 0;
            for row in arr(r.b("rows")) {
                let Some(kw) = row["keyword"].as_str() else {
                    return Err(
                        anyhow!("Cannot read properties of undefined (reading 'trim')").into(),
                    );
                };
                let Some(ex) = db::get(
                    "SELECT id, tags FROM rank_keywords WHERE tracker_id=? AND lower(keyword)=?",
                    params![id, kw.trim().to_lowercase()],
                )?
                else {
                    continue;
                };
                db::run(
                    "UPDATE rank_keywords SET volume=COALESCE(?,volume), cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), weight=COALESCE(?,weight), tags=? WHERE id=?",
                    params![
                        db::sql(&row["volume"]),
                        db::sql(&row["cpc"]),
                        db::sql(&row["kd"]),
                        db::sql(&row["intent"]),
                        db::sql(&row["weight"]),
                        merged_tags(&ex["tags"], arr(&row["tags"]), &[]),
                        ex["id"].as_i64()
                    ],
                )?;
                n += 1;
            }
            ok(json!({ "mapped": n }))
        }
        _ => Err(anyhow!("Unknown action").into()),
    }
}
