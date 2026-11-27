//! Port of src/lib/tools/gmb-tracker.ts and the routes gmb-tracker(+[id], search), gmb-groups.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, fixed_num, number_to_string, or, str_or, to_fixed};
use crate::routes::core::id_of;
use crate::tools::content::decode_uri_component;
use crate::tools::rank_tracker::update_tracker;
use crate::{db, scheduler, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::{get, post};
use futures::future::BoxFuture;
use regex::Regex;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;

pub fn router() -> Router {
    Router::new()
        .route("/api/gmb-tracker", get(list_route).post(create_route))
        .route("/api/gmb-tracker/search", post(search_route))
        .route(
            "/api/gmb-tracker/{id}",
            get(get_route)
                .post(run_route)
                .patch(patch_route)
                .delete(delete_route),
        )
        .route(
            "/api/gmb-groups",
            get(groups_get)
                .post(groups_post)
                .patch(groups_patch)
                .delete(groups_delete),
        )
}

pub fn init() {
    dfs::register_task_handler("gmb-tracker", task_handler);
    scheduler::register_tracker("gmb_trackers", |id| Box::pin(run_scheduled(id)));
}

pub fn get_gmb(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM gmb_trackers WHERE id=?", params![id])
}

/// Search businesses: Google Places (New) when a key is set, else the DataForSEO Maps SERP.
pub async fn search_business(
    q: &str,
    location_code: f64,
    language_code: &str,
    lat: &Value,
    lng: &Value,
) -> Result<Value> {
    let key = settings::get_or_empty("google_places_key");
    if !key.is_empty() {
        let mut body = json!({ "textQuery": q, "languageCode": language_code });
        if util::truthy(lat) {
            body["locationBias"] = json!({ "circle": { "center": { "latitude": lat, "longitude": lng }, "radius": 20000 } });
        }
        let r = dfs::http()
            .post("https://places.googleapis.com/v1/places:searchText")
            .header("content-type", "application/json")
            .header("X-Goog-Api-Key", key)
            .header("X-Goog-FieldMask", "places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.primaryType")
            .body(body.to_string())
            .send()
            .await?;
        let okk = r.status().is_success();
        let jr: Value = r.json().await?;
        if !okk {
            bail!(
                "{}",
                jr["error"]["message"]
                    .as_str()
                    .unwrap_or("Places API error")
            );
        }
        let out: Vec<Value> = arr(&jr["places"])
            .iter()
            .map(|p| {
                let mut m = Map::new();
                crate::js::put(&mut m, "title", p["displayName"].get("text").cloned());
                crate::js::put(&mut m, "address", p.get("formattedAddress").cloned());
                crate::js::put(&mut m, "place_id", p.get("id").cloned());
                m.insert("cid".into(), Value::Null);
                crate::js::put(&mut m, "lat", p["location"].get("latitude").cloned());
                crate::js::put(&mut m, "lng", p["location"].get("longitude").cloned());
                m.insert("rating".into(), p["rating"].clone());
                m.insert("reviews".into(), p["userRatingCount"].clone());
                m.insert("category".into(), p["primaryType"].clone());
                m.insert("source".into(), json!("places"));
                Value::Object(m)
            })
            .collect();
        return Ok(Value::Array(out));
    }
    let mut task = json!({ "keyword": q, "location_code": db::num(location_code), "language_code": language_code, "depth": 20 });
    if util::truthy(lat) {
        task["location_coordinate"] = json!(format!(
            "{},{},13z",
            crate::js::string(lat),
            str_or(lng, "undefined")
        ));
    }
    let (result, _, _) = dfs::one(
        "/v3/serp/google/maps/live/advanced",
        task,
        &Opts::tool("gmb-tracker").cache(3600),
    )
    .await?;
    let out: Vec<Value> = arr(&result["items"])
        .iter()
        .filter(|i| i["type"] == "maps_search")
        .map(|i| {
            let mut m = Map::new();
            for (k, src) in [
                ("title", "title"),
                ("address", "address"),
                ("place_id", "place_id"),
                ("cid", "cid"),
                ("lat", "latitude"),
                ("lng", "longitude"),
            ] {
                crate::js::put(&mut m, k, i.get(src).cloned());
            }
            m.insert("rating".into(), i["rating"]["value"].clone());
            m.insert("reviews".into(), i["rating"]["votes_count"].clone());
            m.insert("category".into(), i["category"].clone());
            m.insert("source".into(), json!("dataforseo"));
            Value::Object(m)
        })
        .collect();
    Ok(Value::Array(out))
}

/// Coordinates / name / cid from a Google Maps URL.
pub fn parse_maps_url(u: &str) -> Result<Value> {
    static AT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"@(-?\d+\.\d+),(-?\d+\.\d+)").unwrap());
    static D3: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)").unwrap());
    static PLACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/place/([^/@]+)").unwrap());
    static CID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[?&]cid=(\d+)").unwrap());
    let m = AT.captures(u).or_else(|| D3.captures(u));
    let raw = PLACE
        .captures(u)
        .map(|c| c[1].replace('+', " "))
        .unwrap_or_default();
    let name = decode_uri_component(&raw)?;
    let cid = CID
        .captures(u)
        .map(|c| json!(c[1].to_string()))
        .unwrap_or(Value::Null);
    Ok(match m {
        Some(c) => {
            json!({ "lat": db::num(c[1].parse().unwrap_or(f64::NAN)), "lng": db::num(c[2].parse().unwrap_or(f64::NAN)), "name": name, "cid": cid })
        }
        None => json!({ "lat": null, "lng": null, "name": name, "cid": cid }),
    })
}

pub fn create_gmb(ws: i64, t: &Value) -> Result<i64> {
    let mut kws = Vec::new();
    for k in arr(&t["keywords"]) {
        let Some(s) = k.as_str() else {
            bail!("k.trim is not a function")
        };
        let kw = s.trim().to_lowercase();
        if !kw.is_empty() {
            kws.push(json!({ "keyword": kw, "enabled": true }));
        }
    }
    let name = if util::truthy(&t["name"]) {
        t["name"].clone()
    } else {
        t["business_name"].clone()
    };
    let (_, id) = db::run(
        "INSERT INTO gmb_trackers (workspace_id, name, business_name, place_id, cid, lat, lng, location_code, language_code, grid, grid_config, keywords, priority, schedule_days, schedule_hour, timezone, tags, group_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        rusqlite::params_from_iter(vec![
            ws.into(),
            db::sql(&name),
            db::sql(&t["business_name"]),
            db::sql(&t["place_id"]),
            db::sql(&t["cid"]),
            db::sql(&t["lat"]),
            db::sql(&t["lng"]),
            db::sql(or(&t["location_code"], &json!(2840))),
            db::sql(or(&t["language_code"], &json!("en"))),
            t["grid"].to_string().into(),
            or(&t["grid_config"], &json!({})).to_string().into(),
            Value::Array(kws).to_string().into(),
            db::sql(or(&t["priority"], &json!(1))),
            db::sql(or(&t["schedule_days"], &json!(0))),
            db::sql(or(&t["schedule_hour"], &json!(6))),
            db::sql(or(&t["timezone"], &json!("UTC"))),
            or(&t["tags"], &json!([])).to_string().into(),
            db::sql(&t["group_id"]),
        ]),
    )?;
    Ok(id)
}

const UPDATABLE: &[&str] = &[
    "name",
    "business_name",
    "place_id",
    "cid",
    "lat",
    "lng",
    "location_code",
    "language_code",
    "grid",
    "grid_config",
    "keywords",
    "priority",
    "schedule_days",
    "schedule_hour",
    "timezone",
    "tags",
    "group_id",
];

pub fn delete_gmb(id: i64) -> Result<()> {
    db::run(
        "DELETE FROM gmb_results WHERE snapshot_id IN (SELECT id FROM gmb_snapshots WHERE tracker_id=?)",
        params![id],
    )?;
    db::run("DELETE FROM gmb_snapshots WHERE tracker_id=?", params![id])?;
    db::run(
        "DELETE FROM annotations WHERE owner_type='gmb_tracker' AND owner_id=?",
        params![id],
    )?;
    db::run("DELETE FROM gmb_trackers WHERE id=?", params![id])?;
    Ok(())
}

fn match_business(t: &Value, listings: &[Value]) -> Value {
    let (cid, pid) = (&t["cid"], &t["place_id"]);
    if let Some(l) = listings.iter().find(|l| {
        (util::truthy(cid) && &l["cid"] == cid) || (util::truthy(pid) && &l["place_id"] == pid)
    }) {
        return l["rank"].clone();
    }
    let name = str_or(&t["business_name"], "").to_lowercase();
    listings
        .iter()
        .find(|l| str_or(&l["title"], "").to_lowercase() == name)
        .map(|l| l["rank"].clone())
        .unwrap_or(Value::Null)
}

fn listings_from(result: &Value) -> Vec<Value> {
    arr(&result["items"])
        .iter()
        .filter(|i| i["type"] == "maps_search")
        .take(20)
        .map(|i| {
            let mut m = Map::new();
            m.insert(
                "rank".into(),
                db::num(crate::js::number(or(&i["rank_group"], &i["rank_absolute"]))),
            );
            m.insert("title".into(), json!(str_or(&i["title"], "")));
            for (k, src) in [("cid", "cid"), ("place_id", "place_id")] {
                m.insert(k.into(), i[src].clone());
            }
            m.insert("rating".into(), i["rating"]["value"].clone());
            m.insert("reviews".into(), i["rating"]["votes_count"].clone());
            for (k, src) in [
                ("lat", "latitude"),
                ("lng", "longitude"),
                ("category", "category"),
                ("address", "address"),
                ("url", "url"),
                ("phone", "phone"),
            ] {
                m.insert(k.into(), i[src].clone());
            }
            if !i["is_claimed"].is_null() {
                m.insert("claimed".into(), i["is_claimed"].clone());
            }
            if !i["work_hours"].is_null() {
                crate::js::put(&mut m, "hours", i["work_hours"].get("timetable").cloned());
            }
            Value::Object(m)
        })
        .collect()
}

fn store_result(
    sid: i64,
    kw: &str,
    idx: i64,
    p: &Value,
    t: &Value,
    listings: &[Value],
) -> Result<()> {
    db::run(
        "INSERT INTO gmb_results (snapshot_id, keyword, point_index, lat, lng, rank, listings) VALUES (?,?,?,?,?,?,?)",
        params![
            sid,
            kw,
            idx,
            db::sql(&p["lat"]),
            db::sql(&p["lng"]),
            db::sql(&match_business(t, listings)),
            Value::Array(listings.to_vec()).to_string()
        ],
    )?;
    Ok(())
}

async fn finish(sid: i64) -> Result<()> {
    let s = db::get("SELECT * FROM gmb_snapshots WHERE id=?", params![sid])?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'tracker_id')"))?;
    db::run(
        "UPDATE gmb_snapshots SET status='done' WHERE id=?",
        params![sid],
    )?;
    let tid = s["tracker_id"].as_i64().unwrap_or(0);
    db::run(
        "UPDATE gmb_trackers SET last_run_at=? WHERE id=?",
        params![db::now_iso(), tid],
    )?;
    db::log(
        "gmb_tracker",
        tid,
        &format!(
            "Snapshot #{sid} finished ({}/{}, ${})",
            crate::js::string(&s["done"]),
            crate::js::string(&s["total"]),
            to_fixed(crate::js::number(&s["cost"]), 4)
        ),
        "info",
    );
    crate::tools::automations::fire_trigger("gmb_tracker_done", tid, json!({ "snapshotId": sid }))
        .await;
    Ok(())
}

fn task_for(t: &Value, sid: i64, kw: &str, p: &Value, i: usize) -> Value {
    let pr = if util::truthy(&t["priority"]) {
        t["priority"].clone()
    } else {
        json!(1)
    };
    json!({
        "keyword": kw, "language_code": t["language_code"],
        "location_coordinate": format!("{},{},15z", number_to_string(crate::js::number(&p["lat"])), number_to_string(crate::js::number(&p["lng"]))),
        "depth": 20, "priority": pr, "tag": format!("{sid}:{i}:{kw}"),
    })
}

pub async fn run_gmb(id: i64, kind: &str, mode: Option<&str>) -> Result<i64> {
    let t = get_gmb(id)?.ok_or_else(|| anyhow!("Tracker not found"))?;
    if db::get(
        "SELECT id FROM gmb_snapshots WHERE tracker_id=? AND status='running'",
        params![id],
    )?
    .is_some()
    {
        bail!("A run is already in progress");
    }
    let grid: Vec<(usize, Value)> = arr(&db::j(&t["grid"], json!([])))
        .iter()
        .cloned()
        .enumerate()
        .filter(|(_, p)| util::truthy(&p["enabled"]))
        .collect();
    let kws: Vec<String> = arr(&db::j(&t["keywords"], json!([])))
        .iter()
        .filter(|k| util::truthy(&k["enabled"]))
        .map(|k| str_or(&k["keyword"], "undefined"))
        .collect();
    let jobs: Vec<(String, usize, Value)> = kws
        .iter()
        .flat_map(|kw| grid.iter().map(move |(i, p)| (kw.clone(), *i, p.clone())))
        .collect();
    if jobs.is_empty() {
        bail!("No enabled keywords / grid points");
    }
    let (_, sid) = db::run(
        "INSERT INTO gmb_snapshots (tracker_id, status, total, type) VALUES (?,?,?,?)",
        params![id, "running", jobs.len() as i64, kind],
    )?;
    db::log(
        "gmb_tracker",
        id,
        &format!(
            "Run started: {} keywords × {} points = {} requests",
            kws.len(),
            grid.len(),
            jobs.len()
        ),
        "info",
    );
    let mode = mode.map(str::to_string).unwrap_or_else(|| {
        if t["priority"] == 0 {
            "live".into()
        } else {
            "queue".into()
        }
    });
    if mode == "queue" {
        let tasks: Vec<Value> = jobs
            .iter()
            .map(|(kw, i, p)| task_for(&t, sid, kw, p, *i))
            .collect();
        let ids = dfs::task_post(
            "google_maps",
            &tasks,
            dfs::TaskMeta {
                tool: "gmb-tracker",
                owner_type: "gmb-tracker",
                owner_id: sid,
                keyword_of: None,
            },
        )
        .await?;
        let rejected = ids.iter().filter(|x| x.is_none()).count();
        if rejected > 0 {
            db::run(
                "UPDATE gmb_snapshots SET total = total - ? WHERE id=?",
                params![rejected as i64, sid],
            )?;
        }
        if ids.len() == rejected {
            finish(sid).await?;
        }
        return Ok(sid);
    }
    tokio::spawn(async move {
        util::p_map(jobs, 6, |(kw, i, p), _| {
            let t = &t;
            async move {
                match dfs::one(
                    "/v3/serp/google/maps/live/advanced",
                    task_for(t, sid, &kw, &p, i),
                    &Opts::tool("gmb-tracker").cache(0),
                )
                .await
                {
                    Ok((result, cost, _)) => {
                        let _ = store_result(sid, &kw, i as i64, &p, t, &listings_from(&result));
                        let _ = db::run(
                            "UPDATE gmb_snapshots SET done=done+1, cost=cost+? WHERE id=?",
                            params![cost, sid],
                        );
                    }
                    Err(e) => {
                        db::log(
                            "gmb_tracker",
                            id,
                            &format!(
                                "{kw} @{},{}: {e}",
                                crate::js::string(&p["lat"]),
                                crate::js::string(&p["lng"])
                            ),
                            "error",
                        );
                        let _ = db::run(
                            "UPDATE gmb_snapshots SET done=done+1 WHERE id=?",
                            params![sid],
                        );
                    }
                }
            }
        })
        .await;
        if let Err(e) = finish(sid).await {
            db::log("gmb_tracker", id, &format!("Error: {e}"), "error");
        }
    });
    Ok(sid)
}

fn task_handler(task: Value, result: Option<Value>) -> BoxFuture<'static, Result<()>> {
    Box::pin(async move {
        let sid = task["owner_id"].as_i64().unwrap_or(0);
        let Some(snap) = db::get("SELECT * FROM gmb_snapshots WHERE id=?", params![sid])? else {
            return Ok(());
        };
        let Some(t) = get_gmb(snap["tracker_id"].as_i64().unwrap_or(0))? else {
            return Ok(());
        };
        let tag = str_or(&db::j(&task["payload"], json!({}))["tag"], "");
        let mut parts = tag.split(':');
        parts.next();
        let idx = crate::js::number(&json!(parts.next().unwrap_or("")));
        let kw = parts.collect::<Vec<_>>().join(":");
        let grid = db::j(&t["grid"], json!([]));
        let p = if idx.is_finite() && idx >= 0.0 && idx.fract() == 0.0 {
            grid.get(idx as usize).cloned()
        } else {
            None
        };
        if let (Some(r), Some(p)) = (result.filter(|r| !r.is_null()), p) {
            store_result(sid, &kw, idx as i64, &p, &t, &listings_from(&r))?;
        }
        db::run(
            "UPDATE gmb_snapshots SET done=done+1, cost=cost+? WHERE id=?",
            params![task["cost"].as_f64().unwrap_or(0.0), sid],
        )?;
        let pending = db::int(
            "SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='gmb-tracker' AND owner_id=? AND id<>? AND state IN ('waiting','needs_confirmation','ready','importing')",
            params![sid, task["id"].as_str()],
        )?;
        if pending == 0 {
            finish(sid).await?;
        }
        Ok(())
    })
}

pub async fn run_scheduled(id: i64) -> Result<()> {
    if let Err(e) = run_gmb(id, "scheduled", None).await {
        db::log(
            "gmb_tracker",
            id,
            &format!("Scheduled run skipped: {e}"),
            "warn",
        );
    }
    Ok(())
}

/* ---------------- analysis ---------------- */

pub fn summarize(sid: i64, kw: Option<&str>) -> Result<Value> {
    let rows = match kw {
        Some(k) => db::all(
            "SELECT rank FROM gmb_results WHERE snapshot_id=? AND keyword=?",
            params![sid, k],
        )?,
        None => db::all(
            "SELECT rank FROM gmb_results WHERE snapshot_id=?",
            params![sid],
        )?,
    };
    let ranks: Vec<f64> = rows
        .iter()
        .map(|r| {
            if r["rank"].is_null() {
                21.0
            } else {
                crate::js::number(&r["rank"])
            }
        })
        .collect();
    let ranked: Vec<f64> = rows
        .iter()
        .filter(|r| !r["rank"].is_null())
        .map(|r| crate::js::number(&r["rank"]))
        .collect();
    let top3 = ranks.iter().filter(|r| **r <= 3.0).count();
    let top10 = ranks.iter().filter(|r| **r <= 10.0).count();
    let avg = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    Ok(json!({
        "arp": if ranks.is_empty() { Value::Null } else { fixed_num(avg(&ranks), 2) },
        "atrp": if ranked.is_empty() { Value::Null } else { fixed_num(avg(&ranked), 2) },
        "solv": if ranks.is_empty() { Value::Null } else { fixed_num(top3 as f64 / ranks.len() as f64 * 100.0, 1) },
        "top3": top3, "top10": top10, "points": ranks.len(), "ranked": ranked.len(),
    }))
}

fn merge(mut a: Value, b: Value) -> Value {
    if let (Some(am), Value::Object(bm)) = (a.as_object_mut(), b) {
        am.extend(bm);
    }
    a
}

pub fn gmb_overview(id: i64) -> Result<Value> {
    let t = get_gmb(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'keywords')"))?;
    let mut snaps = Vec::new();
    for s in db::all(
        "SELECT * FROM gmb_snapshots WHERE tracker_id=? ORDER BY created_at",
        params![id],
    )? {
        let sm = summarize(s["id"].as_i64().unwrap_or(0), None)?;
        snaps.push(merge(s, sm));
    }
    let kws = db::j(&t["keywords"], json!([]));
    let done: Vec<&Value> = snaps
        .iter()
        .rev()
        .filter(|s| s["status"] == "done")
        .collect();
    let last = done.first().map(|s| (*s).clone());
    let prev_id = done.get(1).and_then(|s| s["id"].as_i64());
    let mut per_keyword = Vec::new();
    for k in arr(&kws) {
        let kw = str_or(&k["keyword"], "undefined");
        let cur = match &last {
            Some(l) => Some(summarize(l["id"].as_i64().unwrap_or(0), Some(&kw))?),
            None => None,
        };
        let prev = match prev_id {
            Some(p) => Some(summarize(p, Some(&kw))?),
            None => None,
        };
        let mut row = k.clone();
        if let Some(c) = &cur {
            row = merge(row, c.clone());
        }
        row["prev_arp"] = prev.map(|p| p["arp"].clone()).unwrap_or(Value::Null);
        row["latest_rank"] = cur.map(|c| c["arp"].clone()).unwrap_or(Value::Null);
        per_keyword.push(row);
    }
    let mut tracker = t.clone();
    tracker["grid"] = db::j(&t["grid"], json!([]));
    tracker["grid_config"] = db::j(&t["grid_config"], json!({}));
    tracker["keywords"] = kws;
    tracker["tags"] = db::j(&t["tags"], json!([]));
    let mut out = Map::new();
    out.insert("tracker".into(), tracker);
    out.insert("snapshots".into(), json!(snaps));
    crate::js::put(&mut out, "last", last);
    out.insert("perKeyword".into(), json!(per_keyword));
    out.insert(
        "annotations".into(),
        json!(db::all(
            "SELECT * FROM annotations WHERE owner_type='gmb_tracker' AND owner_id=? ORDER BY date",
            params![id]
        )?),
    );
    out.insert("running".into(), db::get("SELECT * FROM gmb_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1", params![id])?.unwrap_or(Value::Null));
    out.insert("logs".into(), json!(db::all("SELECT * FROM run_logs WHERE owner_type='gmb_tracker' AND owner_id=? ORDER BY id DESC LIMIT 50", params![id])?));
    Ok(Value::Object(out))
}

pub fn snapshot_grid(sid: f64, kw: &str) -> Result<Value> {
    let rows = db::all(
        "SELECT point_index, lat, lng, rank, listings FROM gmb_results WHERE snapshot_id=? AND keyword=? ORDER BY point_index",
        params![sid, kw],
    )?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|mut r| {
                r["listings"] = db::j(&r["listings"], json!([]));
                r
            })
            .collect(),
    ))
}

pub fn snapshot_competitors(sid: f64, kw: Option<&str>) -> Result<Value> {
    let rows = match kw {
        Some(k) => db::all(
            "SELECT listings FROM gmb_results WHERE snapshot_id=? AND keyword=?",
            params![sid, k],
        )?,
        None => db::all(
            "SELECT listings FROM gmb_results WHERE snapshot_id=?",
            params![sid],
        )?,
    };
    let mut m: Vec<(String, Map<String, Value>, f64, f64, f64)> = Vec::new();
    for r in &rows {
        for l in arr(&db::j(&r["listings"], json!([]))) {
            let key = crate::js::string(or(or(&l["cid"], &l["place_id"]), &l["title"]));
            let rank = crate::js::number(&l["rank"]);
            let ix = match m.iter().position(|x| x.0 == key) {
                Some(i) => i,
                None => {
                    let mut e = Map::new();
                    e.insert("key".into(), json!(key));
                    for f in [
                        "title", "cid", "place_id", "rating", "reviews", "category", "address",
                        "lat", "lng",
                    ] {
                        e.insert(f.into(), l[f].clone());
                    }
                    m.push((key.clone(), e, 0.0, 0.0, 0.0));
                    let i = m.len() - 1;
                    m[i].1.insert("appearances".into(), json!(0));
                    m[i].1.insert("rankSum".into(), json!(0));
                    m[i].1.insert("top3".into(), json!(0));
                    crate::js::put(&mut m[i].1, "hours", l.get("hours").cloned());
                    crate::js::put(&mut m[i].1, "claimed", l.get("claimed").cloned());
                    i
                }
            };
            m[ix].2 += 1.0;
            m[ix].3 += rank;
            if rank <= 3.0 {
                m[ix].4 += 1.0;
            }
        }
    }
    let total = if rows.is_empty() {
        1.0
    } else {
        rows.len() as f64
    };
    let mut out: Vec<(f64, f64, Value)> = m
        .into_iter()
        .map(|(_, mut e, apps, sum, top3)| {
            e.insert("appearances".into(), db::num(apps));
            e.insert("rankSum".into(), db::num(sum));
            e.insert("top3".into(), db::num(top3));
            let avg: f64 = to_fixed(sum / apps, 2).parse().unwrap_or(f64::NAN);
            let solv: f64 = to_fixed(top3 / total * 100.0, 1).parse().unwrap_or(0.0);
            e.insert("avg_rank".into(), db::num(avg));
            e.insert("coverage".into(), fixed_num(apps / total * 100.0, 1));
            e.insert("solv".into(), db::num(solv));
            (solv, avg, Value::Object(e))
        })
        .collect();
    out.sort_by(|a, b| {
        (b.0 - a.0)
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(
                (a.1 - b.1)
                    .partial_cmp(&0.0)
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
    });
    Ok(Value::Array(out.into_iter().map(|x| x.2).collect()))
}

/* ---------------- routes ---------------- */

async fn list_route(r: Req) -> ApiResult {
    let rows = db::all(
        "SELECT t.*, (SELECT COUNT(*) FROM gmb_snapshots s WHERE s.tracker_id=t.id AND status='done') runs, (SELECT status FROM gmb_snapshots s WHERE s.tracker_id=t.id ORDER BY id DESC LIMIT 1) last_status, (SELECT done||'/'||total FROM gmb_snapshots s WHERE s.tracker_id=t.id AND status='running' ORDER BY id DESC LIMIT 1) progress FROM gmb_trackers t WHERE workspace_id=? ORDER BY created_at DESC",
        params![r.ws],
    )?;
    let mut out = Vec::new();
    for mut t in rows {
        let last = db::get(
            "SELECT id FROM gmb_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1",
            params![t["id"].as_i64()],
        )?;
        let s = match last {
            Some(l) => Some(summarize(l["id"].as_i64().unwrap_or(0), None)?),
            None => None,
        };
        t["keywords"] = db::j(&t["keywords"], json!([]));
        t["grid"] = json!(
            arr(&db::j(&t["grid"], json!([])))
                .iter()
                .filter(|p| util::truthy(&p["enabled"]))
                .count()
        );
        t["tags"] = db::j(&t["tags"], json!([]));
        t["arp"] = s.as_ref().map(|s| s["arp"].clone()).unwrap_or(Value::Null);
        t["solv"] = s.map(|s| s["solv"].clone()).unwrap_or(Value::Null);
        out.push(t);
    }
    ok(json!(out))
}

async fn create_route(r: Req) -> ApiResult {
    if !util::truthy(r.b("business_name")) || !util::truthy(r.b("lat")) || !util::truthy(r.b("lng"))
    {
        return Err(anyhow!("Business and coordinates required").into());
    }
    if arr(r.b("grid")).is_empty() {
        return Err(anyhow!("Grid is empty").into());
    }
    let mut spec = r.body.clone();
    spec["location_code"] = db::num(r.b_num("location_code", 2840.0));
    spec["lat"] = db::num(crate::js::number(r.b("lat")));
    spec["lng"] = db::num(crate::js::number(r.b("lng")));
    spec["priority"] = db::num(r.b_num("priority", 1.0));
    ok(json!({ "id": create_gmb(r.ws, &spec)? }))
}

async fn get_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    match r.q("view") {
        Some("grid") => ok(snapshot_grid(
            r.q_num("snapshot", f64::NAN),
            r.q_or("keyword", ""),
        )?),
        Some("competitors") => ok(snapshot_competitors(
            r.q_num("snapshot", f64::NAN),
            r.q("keyword").filter(|s| !s.is_empty()),
        )?),
        _ => ok(gmb_overview(id)?),
    }
}

async fn run_route(Path(id): Path<String>, r: Req) -> ApiResult {
    ok(json!({ "snapshot": run_gmb(id_of(&id), "manual", r.b_str("mode")).await? }))
}

async fn patch_route(Path(id): Path<String>, r: Req) -> ApiResult {
    update_tracker("gmb_trackers", UPDATABLE, id_of(&id), &r.body, false)?;
    ok(json!({ "ok": true }))
}

async fn delete_route(Path(id): Path<String>, r: Req) -> ApiResult {
    if let Some(sid) = r.q("snapshot").filter(|s| !s.is_empty()) {
        let sid = crate::js::number(&json!(sid));
        db::run("DELETE FROM gmb_results WHERE snapshot_id=?", params![sid])?;
        db::run("DELETE FROM gmb_snapshots WHERE id=?", params![sid])?;
        return ok(json!({ "ok": true }));
    }
    delete_gmb(id_of(&id))?;
    ok(json!({ "ok": true }))
}

async fn search_route(r: Req) -> ApiResult {
    static MAPS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"google\.[a-z.]+/maps|maps\.app\.goo\.gl").unwrap());
    let q = str_or(r.b("q"), "undefined");
    if MAPS.is_match(&q) {
        let p = parse_maps_url(&q)?;
        let title = if util::truthy(&p["name"]) {
            p["name"].clone()
        } else {
            json!("Business from URL")
        };
        return ok(
            json!([{ "title": title, "address": "", "place_id": null, "cid": p["cid"], "lat": p["lat"], "lng": p["lng"], "source": "url" }]),
        );
    }
    ok(search_business(
        &q,
        r.b_num("location_code", 2840.0),
        &r.b_or("language_code", "en"),
        r.b("lat"),
        r.b("lng"),
    )
    .await?)
}

async fn groups_get(r: Req) -> ApiResult {
    if let Some(id) = r.q("id").filter(|s| !s.is_empty()) {
        let gid = crate::js::number(&json!(id));
        let g = db::get("SELECT * FROM gmb_groups WHERE id=?", params![gid])?;
        let trackers = db::all(
            "SELECT id, name, business_name, keywords, lat, lng FROM gmb_trackers WHERE group_id=?",
            params![gid],
        )?;
        let mut rows = Vec::new();
        for mut t in trackers {
            let snaps = db::all(
                "SELECT id, created_at FROM gmb_snapshots WHERE tracker_id=? AND status='done' ORDER BY created_at",
                params![t["id"].as_i64()],
            )?;
            let mut series = Vec::new();
            for s in &snaps {
                let date: String = str_or(&s["created_at"], "").chars().take(10).collect();
                series.push(merge(
                    json!({ "date": date }),
                    summarize(s["id"].as_i64().unwrap_or(0), None)?,
                ));
            }
            let (last, prev) = (
                series.last().cloned(),
                if series.len() >= 2 {
                    series.get(series.len() - 2).cloned()
                } else {
                    None
                },
            );
            t["keywords"] = json!(arr(&db::j(&t["keywords"], json!([]))).len());
            let g = |s: &Option<Value>, k: &str, d: Value| {
                s.as_ref().map(|s| or(&s[k], &d).clone()).unwrap_or(d)
            };
            t["arp"] = g(&last, "arp", Value::Null);
            t["solv"] = g(&last, "solv", Value::Null);
            t["top3"] = g(&last, "top3", json!(0));
            t["points"] = g(&last, "points", json!(0));
            t["prev_arp"] = g(&prev, "arp", Value::Null);
            t["prev_solv"] = g(&prev, "solv", Value::Null);
            t["series"] = json!(series);
            rows.push(t);
        }
        let agg: Vec<&Value> = rows.iter().filter(|r| !r["arp"].is_null()).collect();
        let avg = |k: &str, d: usize| {
            if agg.is_empty() {
                Value::Null
            } else {
                fixed_num(
                    agg.iter().map(|r| crate::js::number(&r[k])).sum::<f64>() / agg.len() as f64,
                    d,
                )
            }
        };
        let mut out = Map::new();
        crate::js::put(&mut out, "group", g);
        out.insert("trackers".into(), json!(rows));
        out.insert("summary".into(), json!({ "locations": rows.len(), "avg_arp": avg("arp", 2), "avg_solv": avg("solv", 1) }));
        return ok(Value::Object(out));
    }
    ok(json!(db::all(
        "SELECT g.*, (SELECT COUNT(*) FROM gmb_trackers t WHERE t.group_id=g.id) locations FROM gmb_groups g WHERE workspace_id=? ORDER BY name",
        params![r.ws]
    )?))
}

async fn groups_post(r: Req) -> ApiResult {
    let (_, gid) = db::run(
        "INSERT INTO gmb_groups (workspace_id, name) VALUES (?,?)",
        params![r.ws, db::sql(r.b("name"))],
    )?;
    for t in arr(r.b("tracker_ids")) {
        db::run(
            "UPDATE gmb_trackers SET group_id=? WHERE id=?",
            params![gid, db::sql(t)],
        )?;
    }
    ok(json!({ "id": gid }))
}

async fn groups_patch(r: Req) -> ApiResult {
    if util::truthy(r.b("name")) {
        db::run(
            "UPDATE gmb_groups SET name=? WHERE id=?",
            params![db::sql(r.b("name")), db::sql(r.b("id"))],
        )?;
    }
    for t in arr(r.b("add")) {
        db::run(
            "UPDATE gmb_trackers SET group_id=? WHERE id=?",
            params![db::sql(r.b("id")), db::sql(t)],
        )?;
    }
    for t in arr(r.b("remove")) {
        db::run(
            "UPDATE gmb_trackers SET group_id=NULL WHERE id=?",
            params![db::sql(t)],
        )?;
    }
    ok(json!({ "ok": true }))
}

async fn groups_delete(r: Req) -> ApiResult {
    let id = r.q_num("id", f64::NAN);
    db::run(
        "UPDATE gmb_trackers SET group_id=NULL WHERE group_id=?",
        params![id],
    )?;
    db::run("DELETE FROM gmb_groups WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maps_urls() {
        let p = parse_maps_url(
            "https://www.google.com/maps/place/Joe's+Pizza/@40.7305,-74.0021,17z?cid=123",
        )
        .unwrap();
        assert_eq!(
            p,
            json!({"lat": 40.7305, "lng": -74.0021, "name": "Joe's Pizza", "cid": "123"})
        );
        let l = listings_from(
            &json!({"items": [{"type": "maps_search", "rank_group": 2, "title": "A", "rating": {"value": 4.5, "votes_count": 10}, "work_hours": {"timetable": null}}]}),
        );
        assert_eq!(l[0]["rank"], 2);
        assert_eq!(l[0]["hours"], Value::Null);
        assert!(l[0].get("claimed").is_none());
    }
}
