//! Ports of src/lib/tools/{serp-clustering,semantic-clustering,serp-extractor,ads-vision}.ts and the
//! routes serp, serp-similarity, serp-uule, serp-clustering(+[id]), semantic-clustering(+[id]),
//! serp-extractor(+[id]), ads-vision.

use crate::api::{ApiResult, Req, ok};
use crate::cluster::{self, Cluster};
use crate::dfs::{self, Opts};
use crate::js::{arr, or, str_or};
use crate::keyword_metrics::{self as km, Loc};
use crate::routes::core::id_of;
use crate::serp::{self, Serp, SerpOptions};
use crate::{ai, db, reports, settings, util};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::extract::Path;
use axum::routing::post;
use futures::future::BoxFuture;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

pub fn router() -> Router {
    Router::new()
        .route("/api/serp", post(serp_route))
        .route("/api/serp-similarity", post(similarity_route))
        .route("/api/serp-uule", post(uule_route))
        .route("/api/serp-clustering", post(clustering_route))
        .route("/api/serp-clustering/{id}", post(clustering_action))
        .route("/api/semantic-clustering", post(semantic_route))
        .route("/api/semantic-clustering/{id}", post(semantic_action))
        .route("/api/serp-extractor", post(extractor_route))
        .route("/api/serp-extractor/{id}", post(extractor_action))
        .route("/api/ads-vision", post(ads_route))
}

pub fn init() {
    dfs::register_task_handler("serp-clustering", clustering_task_handler);
}

/// SERP options from a report config (`location_code`, `language_code`, `device`, `method`, `engine`).
pub fn serp_opts(c: &Value, depth: i64, tool: &str, cache_sec: Option<i64>) -> SerpOptions {
    SerpOptions {
        location_code: c["location_code"].as_f64().map(|f| f as i64),
        language_code: c["language_code"].as_str().map(str::to_string),
        device: c["device"].as_str().map(str::to_string),
        depth: Some(depth),
        method: c["method"].as_str().map(str::to_string),
        engine: c["engine"].as_str().map(str::to_string),
        tool: Some(tool.to_string()),
        cache_sec,
        ..Default::default()
    }
}

fn top_items(s: &Serp, n: usize) -> Vec<Value> {
    s.organic().take(n).map(|o| json!({ "position": o.position, "url": o.url, "domain": o.domain, "title": o.title })).collect()
}

fn serp_row(kw: &str, s: &Serp) -> Value {
    let urls: Vec<&String> = s
        .organic()
        .filter_map(|o| o.url.as_ref().filter(|u| !u.is_empty()))
        .collect();
    json!({ "keyword": kw, "urls": urls, "items": top_items(s, 10) })
}

fn name_or(c: &Value, default: String) -> String {
    if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        default
    }
}

/// Lowercase, trim and de-duplicate `c.keywords` in place (objects with a `keyword`).
fn dedupe_keywords(c: &mut Value) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for k in arr(&c["keywords"]) {
        let Some(s) = k["keyword"].as_str() else {
            anyhow::bail!("Cannot read properties of undefined (reading 'trim')")
        };
        let kw = s.trim().to_lowercase();
        if kw.is_empty() || !seen.insert(kw.clone()) {
            continue;
        }
        let mut k = k.clone();
        k["keyword"] = json!(kw);
        out.push(k);
    }
    c["keywords"] = Value::Array(out);
    Ok(())
}

/* ---------------- SERP clustering ---------------- */

fn twin_key(k: &str) -> String {
    let mut w: Vec<String> = k
        .to_lowercase()
        .split_whitespace()
        .map(str::to_string)
        .collect();
    w.sort();
    w.join(" ")
}

pub fn start_serp_clustering(ws: i64, mut c: Value) -> Result<i64> {
    dedupe_keywords(&mut c)?;
    let n = arr(&c["keywords"]).len();
    let id = reports::create(
        ws,
        "serp-clustering",
        &name_or(&c, format!("{n} keywords · SERP clustering")),
        &c,
        n as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let mut kw_rows: Vec<Value> = arr(&c["keywords"]).to_vec();
        if util::truthy(&c["check_metrics"]) {
            let src = c["source"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| settings::get("dfs_default_metrics_source", "labs"));
            let need: Vec<String> = kw_rows
                .iter()
                .filter(|k| k["volume"].is_null())
                .map(|k| str_or(&k["keyword"], ""))
                .collect();
            if !need.is_empty() {
                let loc = Loc {
                    location_code: c["location_code"].clone(),
                    language_code: c["language_code"].clone(),
                    tool: Some("serp-clustering"),
                    cache_sec: None,
                };
                let (map, cost) = km::fetch(&need, &src, &loc).await?;
                ctx.cost(cost);
                for k in kw_rows.iter_mut() {
                    if let Some(m) = map.get(&str_or(&k["keyword"], "")) {
                        for f in ["volume", "cpc", "intent"] {
                            k[f] = or(&k[f], &m[f]).clone();
                        }
                        k["kd"] = m["kd"].clone();
                        k["trend"] = m["trend"].clone();
                    }
                }
                ctx.log(&format!(
                    "Metrics for {} keywords, cost ${}",
                    need.len(),
                    crate::js::to_fixed(cost, 4)
                ));
            }
        }
        let items: Vec<(Option<String>, Value)> = kw_rows
            .iter()
            .map(|k| (Some(str_or(&k["keyword"], "")), k.clone()))
            .collect();
        reports::add_items(id, "kw", &items)?;
        let mut twins: HashMap<String, String> = HashMap::new();
        let mut to_scrape: Vec<String> = Vec::new();
        let use_twins = util::truthy(&c["twins"]);
        for k in &kw_rows {
            let kw = str_or(&k["keyword"], "");
            let tk = if use_twins { twin_key(&kw) } else { kw.clone() };
            if let Some(orig) = twins.get(&tk) {
                reports::upsert_item(
                    id,
                    "serp",
                    &kw,
                    &json!({ "keyword": kw, "urls": [], "items": [], "reused_from": orig }),
                )?;
                continue;
            }
            twins.insert(tk, kw.clone());
            to_scrape.push(kw);
        }
        ctx.log(&format!(
            "{} SERPs to fetch ({} reused for word-order twins)",
            to_scrape.len(),
            kw_rows.len() - to_scrape.len()
        ));
        let cache_sec = (crate::js::number(&c["reuse_days"]).max(0.0) * 86400.0) as i64;
        let method = str_or(&c["method"], "undefined");
        if c["mode"] == "queue" && method == "dfs" {
            let tasks: Vec<Value> = to_scrape
                .iter()
                .map(|kw| json!({ "keyword": kw, "location_code": c["location_code"], "language_code": c["language_code"], "device": c["device"], "depth": 10, "priority": c["priority"], "tag": id.to_string() }))
                .collect();
            let ids = dfs::task_post(
                "organic_serp",
                &tasks,
                dfs::TaskMeta {
                    tool: "serp-clustering",
                    owner_type: "serp-clustering",
                    owner_id: id,
                    keyword_of: None,
                },
            )
            .await?;
            let rejected = ids.iter().filter(|x| x.is_none()).count();
            let lane = if c["priority"] == 2 {
                "high"
            } else {
                "standard"
            };
            let rej = if rejected > 0 {
                format!(", {rejected} rejected")
            } else {
                String::new()
            };
            ctx.log(&format!("Posted {} tasks to the {lane} queue{rej}. Results are imported by the Task Monitor; clustering runs automatically when all arrive.", ids.len() - rejected));
            reports::update(
                id,
                &[
                    ("status", json!("running")),
                    ("progress", json!(0)),
                    ("total", json!(to_scrape.len())),
                ],
            )?;
            return Err(anyhow!(reports::QUEUED));
        }
        let opts = serp_opts(
            &c,
            10,
            "serp-clustering",
            (cache_sec > 0).then_some(cache_sec),
        );
        let done = Arc::new(AtomicUsize::new(0));
        util::p_map(to_scrape, if method == "dfs" { 8 } else { 1 }, |kw, _| {
            let (ctx, opts, done) = (&ctx, &opts, done.clone());
            async move {
                if ctx.cancelled() {
                    return;
                }
                let row = match serp::fetch(&kw, opts).await {
                    Ok(s) => {
                        ctx.cost(s.cost);
                        serp_row(&kw, &s)
                    }
                    Err(e) => {
                        ctx.log(&format!("{kw}: {e}"));
                        json!({ "keyword": kw, "urls": [], "items": [], "error": e.to_string() })
                    }
                };
                let _ = reports::upsert_item(id, "serp", &kw, &row);
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                if d % 10 == 0 {
                    ctx.progress(d as i64, None);
                }
            }
        })
        .await;
        ctx.progress(done.load(Ordering::Relaxed) as i64, None);
        recluster(id, None)
    });
    Ok(id)
}

fn kw_map(kws: &[Value]) -> HashMap<String, Value> {
    kws.iter()
        .map(|k| (str_or(&k["keyword"], ""), k.clone()))
        .collect()
}

fn threshold_of(t: &Value) -> usize {
    let f = crate::js::number(t);
    if f.is_finite() {
        f.ceil().max(0.0) as usize
    } else {
        usize::MAX
    }
}

/// `recluster(id, override?)`; `override` is the route's `{threshold, algo, strategy, target_domain}` body.
pub fn recluster(id: i64, over: Option<&Value>) -> Result<Value> {
    let report = reports::get(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
    let mut c = db::j(&report["config"], json!({}));
    if let Some(o) = over {
        let m = c.as_object_mut().ok_or_else(|| anyhow!("bad config"))?;
        for k in ["threshold", "algo", "strategy", "target_domain"] {
            match o.get(k) {
                Some(v) => {
                    m.insert(k.into(), v.clone());
                }
                None => {
                    m.shift_remove(k);
                }
            }
        }
        reports::update(id, &[("config", c.clone())])?;
    }
    let kws = reports::get_items(id, Some("kw"))?;
    let serp_items = reports::get_items(id, Some("serp"))?;
    let by_kw: HashMap<String, Value> = serp_items
        .iter()
        .map(|s| (str_or(&s["keyword"], ""), s.clone()))
        .collect();
    let urls_of =
        |s: &Value| -> Vec<String> { arr(&s["urls"]).iter().map(crate::js::string).collect() };
    let mut serps: HashMap<String, Vec<String>> = HashMap::new();
    for s in &serp_items {
        let v = if util::truthy(&s["reused_from"]) {
            by_kw
                .get(&str_or(&s["reused_from"], ""))
                .map(urls_of)
                .unwrap_or_default()
        } else {
            urls_of(s)
        };
        serps.insert(str_or(&s["keyword"], ""), v);
    }
    let by_cpc = c["strategy"] == "cpc";
    let mut sorted = kws.clone();
    sorted.sort_by(|a, b| {
        let f =
            |v: &Value| crate::js::number(or(&v[if by_cpc { "cpc" } else { "volume" }], &json!(0)));
        f(b).partial_cmp(&f(a)).unwrap_or(std::cmp::Ordering::Equal)
    });
    let order: Vec<String> = sorted.iter().map(|k| str_or(&k["keyword"], "")).collect();
    let threshold = if c["threshold"].is_null() {
        4
    } else {
        threshold_of(&c["threshold"])
    };
    let algo = c["algo"].as_str().unwrap_or("default").to_string();
    let (clusters, unclustered) = cluster::cluster_serps(&order, &serps, threshold, &algo, 10);
    reports::delete_items(id, Some("cluster"))?;
    let kmap = kw_map(&kws);
    let target = c["target_domain"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let rank_of = |kw: &str| -> Value {
        let Some(t) = &target else { return Value::Null };
        let s = by_kw.get(kw);
        let items = match s {
            Some(s) if util::truthy(&s["reused_from"]) => by_kw
                .get(&str_or(&s["reused_from"], ""))
                .map(|r| r["items"].clone()),
            Some(s) => Some(s["items"].clone()),
            None => None,
        };
        let hit = items.as_ref().and_then(|i| {
            arr(i)
                .iter()
                .find(|i| util::matches_domain(i["url"].as_str().unwrap_or(""), t, true))
                .cloned()
        });
        hit.map(|h| json!({ "position": h["position"], "url": h["url"] }))
            .unwrap_or(Value::Null)
    };
    let g = |k: &str, f: &str| kmap.get(k).map(|v| v[f].clone()).unwrap_or(Value::Null);
    let rows: Vec<(Option<String>, Value)> = clusters
        .iter()
        .enumerate()
        .map(|(i, cl)| {
            let members: Vec<Value> = cl
                .keywords
                .iter()
                .enumerate()
                .map(|(idx, k)| {
                    let reused = by_kw.get(k).is_some_and(|s| util::truthy(&s["reused_from"]));
                    json!({ "keyword": k, "intersections": cl.intersections[idx], "volume": g(k, "volume"), "cpc": g(k, "cpc"), "intent": g(k, "intent"), "reused": reused, "rank": rank_of(k) })
                })
                .collect();
            let ranks: Vec<f64> = members.iter().filter_map(|m| m["rank"]["position"].as_f64()).collect();
            let volume: f64 = members.iter().map(|m| crate::js::number(&m["volume"])).sum();
            let mut ranked_urls: Vec<Value> = Vec::new();
            for m in &members {
                let u = &m["rank"]["url"];
                if util::truthy(u) && !ranked_urls.contains(u) {
                    ranked_urls.push(u.clone());
                }
            }
            let avg = if ranks.is_empty() { Value::Null } else { db::num(ranks.iter().sum::<f64>() / ranks.len() as f64) };
            let best = ranks.iter().cloned().fold(None, |a: Option<f64>, x| Some(a.map_or(x, |a| a.min(x)))).map(db::num).unwrap_or(Value::Null);
            (Some(i.to_string()), json!({ "id": i, "primary": cl.primary, "size": members.len(), "volume": db::num(volume), "members": members, "ranked": ranks.len(), "avg_rank": avg, "best_rank": best, "ranked_urls": ranked_urls }))
        })
        .collect();
    reports::add_items(id, "cluster", &rows)?;
    reports::delete_items(id, Some("unclustered"))?;
    let un: Vec<(Option<String>, Value)> = unclustered.iter().map(|k| (Some(k.clone()), json!({ "keyword": k, "volume": g(k, "volume"), "cpc": g(k, "cpc"), "rank": rank_of(k) }))).collect();
    reports::add_items(id, "unclustered", &un)?;
    let mut summary = Map::new();
    summary.insert("clusters".into(), json!(clusters.len()));
    summary.insert(
        "clustered".into(),
        json!(clusters.iter().map(|c| c.keywords.len()).sum::<usize>()),
    );
    summary.insert("unclustered".into(), json!(unclustered.len()));
    crate::js::put(&mut summary, "threshold", c.get("threshold").cloned());
    crate::js::put(&mut summary, "algo", c.get("algo").cloned());
    let summary = Value::Object(summary);
    reports::update(
        id,
        &[("summary", summary.clone()), ("status", json!("done"))],
    )?;
    Ok(summary)
}

pub async fn add_keywords_and_distribute(id: i64, new_kws: &[Value]) -> Result<Value> {
    let report = reports::get(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
    let c = db::j(&report["config"], json!({}));
    let existing: std::collections::HashSet<String> = reports::get_items(id, Some("kw"))?
        .iter()
        .map(|k| str_or(&k["keyword"], ""))
        .collect();
    let mut fresh = Vec::new();
    for k in new_kws {
        let Some(s) = k["keyword"].as_str() else {
            anyhow::bail!("Cannot read properties of undefined (reading 'trim')")
        };
        let kw = s.trim().to_lowercase();
        if kw.is_empty() || existing.contains(&kw) {
            continue;
        }
        let mut k = k.clone();
        k["keyword"] = json!(kw);
        fresh.push(k);
    }
    if fresh.is_empty() {
        return Ok(json!({ "added": 0 }));
    }
    let summary = db::j(&report["summary"], json!({}));
    let prev_runs = {
        let n = crate::js::number(or(&summary["runs"], &json!(1)));
        if n == 0.0 || n.is_nan() { 1.0 } else { n }
    };
    let run_n = prev_runs + 1.0;
    let items: Vec<(Option<String>, Value)> = fresh
        .iter()
        .map(|k| {
            let mut d = k.clone();
            d["run"] = db::num(run_n);
            d["isNew"] = json!(true);
            (Some(str_or(&k["keyword"], "")), d)
        })
        .collect();
    reports::add_items(id, "kw", &items)?;
    let reuse = crate::js::number(&c["reuse_days"]);
    let opts = serp_opts(
        &c,
        10,
        "serp-clustering",
        (util::truthy(&c["reuse_days"])).then_some((reuse * 86400.0) as i64),
    );
    let cost = Arc::new(Mutex::new(0.0));
    let kws: Vec<String> = fresh.iter().map(|k| str_or(&k["keyword"], "")).collect();
    util::p_map(kws.clone(), 8, |kw, _| {
        let (opts, cost) = (&opts, cost.clone());
        async move {
            match serp::fetch(&kw, opts).await {
                Ok(s) => {
                    *cost.lock().unwrap_or_else(|e| e.into_inner()) += s.cost;
                    let _ = reports::upsert_item(id, "serp", &kw, &serp_row(&kw, &s));
                }
                Err(e) => reports::append_log(id, &format!("{kw}: {e}")),
            }
        }
    })
    .await;
    let cost = *cost.lock().unwrap_or_else(|e| e.into_inner());
    reports::add_cost(id, cost);
    let serps: HashMap<String, Vec<String>> = reports::get_items(id, Some("serp"))?
        .iter()
        .map(|s| {
            (
                str_or(&s["keyword"], ""),
                arr(&s["urls"]).iter().map(crate::js::string).collect(),
            )
        })
        .collect();
    let clusters: Vec<Cluster> = reports::get_items(id, Some("cluster"))?
        .iter()
        .map(|cl| Cluster {
            primary: str_or(&cl["primary"], ""),
            keywords: arr(&cl["members"])
                .iter()
                .map(|m| str_or(&m["keyword"], ""))
                .collect(),
            intersections: arr(&cl["members"])
                .iter()
                .map(|m| m["intersections"].as_u64().unwrap_or(0) as usize)
                .collect(),
        })
        .collect();
    let threshold = if c["threshold"].is_null() {
        usize::MAX
    } else {
        threshold_of(&c["threshold"])
    };
    let (clusters, unclustered) = cluster::distribute(clusters, &kws, &serps, threshold, 10);
    let all_kw = reports::get_items(id, Some("kw"))?;
    let kmap = kw_map(&all_kw);
    let g = |k: &str, f: &str| kmap.get(k).map(|v| v[f].clone()).unwrap_or(Value::Null);
    reports::delete_items(id, Some("cluster"))?;
    let rows: Vec<(Option<String>, Value)> = clusters
        .iter()
        .enumerate()
        .map(|(i, cl)| {
            let volume: f64 = cl.keywords.iter().map(|k| crate::js::number(&g(k, "volume"))).sum();
            let members: Vec<Value> = cl
                .keywords
                .iter()
                .enumerate()
                .map(|(idx, k)| {
                    let is_new = or(&g(k, "isNew"), &json!(false)).clone();
                    let run = or(&g(k, "run"), &json!(1)).clone();
                    json!({ "keyword": k, "intersections": cl.intersections.get(idx), "volume": g(k, "volume"), "cpc": g(k, "cpc"), "intent": g(k, "intent"), "isNew": is_new, "run": run })
                })
                .collect();
            (Some(i.to_string()), json!({ "id": i, "primary": cl.primary, "size": cl.keywords.len(), "volume": db::num(volume), "members": members }))
        })
        .collect();
    reports::add_items(id, "cluster", &rows)?;
    let prev_un: Vec<String> = reports::get_items(id, Some("unclustered"))?
        .iter()
        .map(|u| str_or(&u["keyword"], ""))
        .collect();
    reports::delete_items(id, Some("unclustered"))?;
    let un: Vec<(Option<String>, Value)> = prev_un
        .iter()
        .chain(unclustered.iter())
        .map(|k| {
            (
                Some(k.clone()),
                json!({ "keyword": k, "volume": g(k, "volume") }),
            )
        })
        .collect();
    reports::add_items(id, "unclustered", &un)?;
    let mut s = summary.as_object().cloned().unwrap_or_default();
    s.insert("runs".into(), db::num(run_n));
    s.insert("clusters".into(), json!(clusters.len()));
    s.insert(
        "unclustered".into(),
        json!(prev_un.len() + unclustered.len()),
    );
    reports::update(
        id,
        &[
            ("summary", Value::Object(s)),
            ("total", json!(kmap.len())),
            ("progress", json!(kmap.len())),
        ],
    )?;
    Ok(json!({ "added": fresh.len(), "cost": db::num(cost) }))
}

fn clustering_task_handler(task: Value, result: Option<Value>) -> BoxFuture<'static, Result<()>> {
    Box::pin(async move {
        let id = task["owner_id"].as_i64().unwrap_or(0);
        if reports::get(id)?.is_none() {
            return Ok(());
        }
        let kw = str_or(&task["keyword"], "");
        let tcost = task["cost"].as_f64().unwrap_or(0.0);
        match result {
            Some(r) if !r.is_null() => {
                let s = serp::resolve_google_urls(serp::normalize(&r, tcost)).await;
                reports::upsert_item(id, "serp", &kw, &serp_row(&kw, &s))?;
                reports::add_cost(id, tcost);
            }
            _ => {
                let err = or(&task["error"], &task["state"]).clone();
                reports::upsert_item(
                    id,
                    "serp",
                    &kw,
                    &json!({ "keyword": task["keyword"], "urls": [], "items": [], "error": err }),
                )?;
            }
        }
        let done = reports::get_items(id, Some("serp"))?
            .iter()
            .filter(|s| !util::truthy(&s["reused_from"]))
            .count();
        reports::update(id, &[("progress", json!(done))])?;
        let pending = db::int(
            "SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='serp-clustering' AND owner_id=? AND state IN ('waiting','needs_confirmation','ready','importing') AND id <> ?",
            params![id, task["id"].as_str()],
        )?;
        if pending == 0 {
            reports::append_log(id, "All SERPs arrived; clustering.");
            recluster(id, None)?;
        }
        Ok(())
    })
}

async fn clustering_route(r: Req) -> ApiResult {
    if arr(r.b("keywords")).is_empty() {
        return Err(anyhow!("No keywords").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert(
        "threshold".into(),
        db::num(r.b_num("threshold", 4.0).clamp(3.0, 7.0)),
    );
    c.insert("algo".into(), or(r.b("algo"), &json!("default")).clone());
    c.insert(
        "strategy".into(),
        or(r.b("strategy"), &json!("volume")).clone(),
    );
    c.insert("mode".into(), or(r.b("mode"), &json!("live")).clone());
    c.insert("priority".into(), db::num(r.b_num("priority", 1.0)));
    c.insert("reuse_days".into(), db::num(r.b_num("reuse_days", 30.0)));
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    c.insert("method".into(), or(r.b("method"), &json!("dfs")).clone());
    ok(json!({ "id": start_serp_clustering(r.ws, Value::Object(c))? }))
}

async fn clustering_action(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    match r.b_str("action") {
        Some("recluster") => ok(recluster(id, Some(&r.body))?),
        Some("distribute") => ok(add_keywords_and_distribute(id, arr(r.b("keywords"))).await?),
        Some("analyze") => {
            let rep = reports::get(id)?
                .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
            let c: Value = serde_json::from_str(rep["config"].as_str().unwrap_or("{}"))?;
            let top = if r.b("top").is_null() {
                10
            } else {
                crate::js::number(r.b("top")).max(0.0) as usize
            };
            let mut urls: Vec<String> = Vec::new();
            for s in reports::get_items(id, Some("serp"))?
                .iter()
                .filter(|s| !util::truthy(&s["reused_from"]))
            {
                for i in arr(&s["items"]).iter().take(top) {
                    let u = str_or(&i["url"], "");
                    if !urls.contains(&u) {
                        urls.push(u);
                    }
                }
            }
            let have: std::collections::HashSet<String> = reports::get_items(id, Some("url"))?
                .iter()
                .map(|u| str_or(&u["url"], ""))
                .collect();
            let todo: Vec<String> = urls.into_iter().filter(|u| !have.contains(u)).collect();
            let backlinks = r
                .b("backlinks")
                .as_bool()
                .unwrap_or(r.b("backlinks").is_null() || util::truthy(r.b("backlinks")));
            let traffic = r
                .b("traffic")
                .as_bool()
                .unwrap_or(r.b("traffic").is_null() || util::truthy(r.b("traffic")));
            let (map, cost) = analyze_urls(
                &todo,
                backlinks,
                traffic,
                &c["location_code"],
                &c["language_code"],
                "serp-clustering",
            )
            .await?;
            let items: Vec<(Option<String>, Value)> =
                map.into_iter().map(|(k, v)| (Some(k), v)).collect();
            reports::add_items(id, "url", &items)?;
            reports::add_cost(id, cost);
            ok(json!({ "analyzed": todo.len(), "cost": db::num(cost) }))
        }
        _ => Err(anyhow!("Unknown action").into()),
    }
}

/* ---------------- semantic clustering ---------------- */

fn vec_from_blob(b: &[u8]) -> Vec<f64> {
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f64)
        .collect()
}

/// Get or compute embeddings, persisted in `embeddings` (namespace "keywords").
pub async fn embed_cached(
    ws: i64,
    texts: &[String],
    model: Option<&str>,
) -> Result<HashMap<String, Vec<f64>>> {
    let m = match model.filter(|s| !s.is_empty()) {
        Some(m) => m.to_string(),
        None => settings::get("embedding_model", "openai:text-embedding-3-small"),
    };
    let mut out = HashMap::new();
    let mut missing = Vec::new();
    {
        let c = db::conn();
        let mut st = c.prepare_cached("SELECT vector FROM embeddings WHERE workspace_id=? AND namespace='keywords' AND text=? AND model=?")?;
        for t in texts {
            match st.query_row(params![ws, t, m], |r| r.get::<_, Vec<u8>>(0)) {
                Ok(b) => {
                    out.insert(t.clone(), vec_from_blob(&b));
                }
                Err(_) => missing.push(t.clone()),
            }
        }
    }
    if !missing.is_empty() {
        let (vectors, _) = ai::embed(&missing, Some(&m)).await?;
        db::tx(|t| {
            let mut st = t.prepare_cached("INSERT OR REPLACE INTO embeddings (workspace_id, namespace, text, vector, model) VALUES (?,?,?,?,?)")?;
            for (i, text) in missing.iter().enumerate() {
                let v = vectors.get(i).cloned().unwrap_or_default();
                let blob: Vec<u8> = v.iter().flat_map(|x| (*x as f32).to_le_bytes()).collect();
                st.execute(params![ws, "keywords", text, blob, m])?;
                out.insert(text.clone(), v);
            }
            Ok(())
        })?;
    }
    Ok(out)
}

pub fn start_semantic(ws: i64, mut c: Value) -> Result<i64> {
    dedupe_keywords(&mut c)?;
    let n = arr(&c["keywords"]).len();
    let id = reports::create(
        ws,
        "semantic-clustering",
        &name_or(&c, format!("{n} keywords · semantic")),
        &c,
        n as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let mut kws: Vec<Value> = arr(&c["keywords"]).to_vec();
        if util::truthy(&c["check_metrics"]) {
            let src = c["source"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| settings::get("dfs_default_metrics_source", "labs"));
            let words: Vec<String> = kws.iter().map(|k| str_or(&k["keyword"], "")).collect();
            let loc = Loc {
                location_code: or(&c["location_code"], &json!(2840)).clone(),
                language_code: or(&c["language_code"], &json!("en")).clone(),
                tool: Some("semantic-clustering"),
                cache_sec: None,
            };
            let (map, cost) = km::fetch(&words, &src, &loc).await?;
            ctx.cost(cost);
            for k in kws.iter_mut() {
                let v = map
                    .get(&str_or(&k["keyword"], ""))
                    .map(|m| m["volume"].clone())
                    .unwrap_or(Value::Null);
                k["volume"] = or(&k["volume"], &v).clone();
            }
        }
        let items: Vec<(Option<String>, Value)> = kws
            .iter()
            .map(|k| (Some(str_or(&k["keyword"], "")), k.clone()))
            .collect();
        reports::add_items(id, "kw", &items)?;
        let model = c["model"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let shown = model
            .clone()
            .unwrap_or_else(|| settings::get("embedding_model", "openai:text-embedding-3-small"));
        ctx.log(&format!("Embedding {} keywords with {shown}", kws.len()));
        let words: Vec<String> = kws.iter().map(|k| str_or(&k["keyword"], "")).collect();
        embed_cached(ws, &words, model.as_deref()).await?;
        ctx.progress(kws.len() as i64, None);
        recluster_semantic(id, Some(crate::js::number(&c["threshold"]))).await
    });
    Ok(id)
}

pub async fn recluster_semantic(id: i64, threshold: Option<f64>) -> Result<Value> {
    let report = reports::get(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
    let mut c = db::j(&report["config"], json!({}));
    if let Some(t) = threshold {
        c["threshold"] = db::num(t);
        reports::update(id, &[("config", c.clone())])?;
    }
    let mut kws = reports::get_items(id, Some("kw"))?;
    kws.sort_by(|a, b| {
        crate::js::number(or(&b["volume"], &json!(0)))
            .partial_cmp(&crate::js::number(or(&a["volume"], &json!(0))))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let words: Vec<String> = kws.iter().map(|k| str_or(&k["keyword"], "")).collect();
    let ws = report["workspace_id"].as_i64().unwrap_or(1);
    let vecs = embed_cached(ws, &words, c["model"].as_str()).await?;
    let items: Vec<(String, Vec<f64>)> = words
        .iter()
        .filter_map(|w| {
            vecs.get(w)
                .filter(|v| !v.is_empty())
                .map(|v| (w.clone(), v.clone()))
        })
        .collect();
    let t = threshold.unwrap_or_else(|| {
        if c["threshold"].is_null() {
            0.8
        } else {
            crate::js::number(&c["threshold"])
        }
    });
    let clusters = cluster::cluster_vectors(&items, t);
    let vol: HashMap<String, f64> = kws
        .iter()
        .map(|k| {
            (
                str_or(&k["keyword"], ""),
                crate::js::number(or(&k["volume"], &json!(0))),
            )
        })
        .collect();
    reports::delete_items(id, Some("cluster"))?;
    let rows: Vec<(Option<String>, Value)> = clusters
        .iter()
        .enumerate()
        .map(|(i, (leader, members))| {
            let volume: f64 = members.iter().map(|(k, _)| vol.get(k).copied().unwrap_or(0.0)).sum();
            let ms: Vec<Value> = members
                .iter()
                .map(|(k, sim)| json!({ "keyword": k, "similarity": crate::js::fixed_num(*sim, 3), "volume": vol.get(k).map(|v| db::num(*v)).unwrap_or(Value::Null) }))
                .collect();
            (Some(i.to_string()), json!({ "id": i, "primary": leader, "size": members.len(), "volume": db::num(volume), "members": ms }))
        })
        .collect();
    reports::add_items(id, "cluster", &rows)?;
    let mut summary = Map::new();
    summary.insert("clusters".into(), json!(clusters.len()));
    summary.insert(
        "singletons".into(),
        json!(clusters.iter().filter(|c| c.1.len() == 1).count()),
    );
    crate::js::put(&mut summary, "threshold", c.get("threshold").cloned());
    let summary = Value::Object(summary);
    reports::update(
        id,
        &[("summary", summary.clone()), ("status", json!("done"))],
    )?;
    Ok(summary)
}

async fn semantic_route(r: Req) -> ApiResult {
    if arr(r.b("keywords")).is_empty() {
        return Err(anyhow!("No keywords").into());
    }
    let mut c = r.body.clone();
    c["threshold"] = db::num(r.b_num("threshold", 0.8));
    ok(json!({ "id": start_semantic(r.ws, c)? }))
}

async fn semantic_action(Path(id): Path<String>, r: Req) -> ApiResult {
    let t = if r.body.get("threshold").is_none() {
        f64::NAN
    } else {
        crate::js::number(r.b("threshold"))
    };
    ok(recluster_semantic(id_of(&id), Some(t)).await?)
}

/* ---------------- SERP extractor ---------------- */

pub fn start_extract(ws: i64, c: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&c["keywords"]).iter().map(crate::js::string).collect();
    let name = name_or(
        &c,
        format!(
            "{} keywords · SERP depth {}",
            keywords.len(),
            crate::js::string(&c["depth"])
        ),
    );
    let id = reports::create(ws, "serp-extractor", &name, &c, keywords.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let depth = c["depth"].as_f64().unwrap_or(10.0) as i64;
        let opts = serp_opts(&c, depth, "serp-extractor", Some(3 * 86400));
        let method = str_or(&c["method"], "dfs");
        let done = Arc::new(AtomicUsize::new(0));
        util::p_map(keywords, if method == "dfs" { 8 } else { 1 }, |kw, _| {
            let (ctx, opts, done) = (&ctx, &opts, done.clone());
            async move {
                if ctx.cancelled() {
                    return;
                }
                let row = match serp::fetch(&kw, opts).await {
                    Ok(s) => {
                        ctx.cost(s.cost);
                        let items: Vec<Value> = s
                            .organic()
                            .map(|o| {
                                let mut m = Map::new();
                                m.insert("position".into(), json!(o.position));
                                m.insert("url".into(), json!(o.url));
                                m.insert("domain".into(), json!(o.domain));
                                m.insert("title".into(), json!(o.title));
                                crate::js::put(&mut m, "description", o.description.clone());
                                Value::Object(m)
                            })
                            .collect();
                        let aio = if s.ai_overview.is_null() {
                            Value::Null
                        } else {
                            json!({ "refs": arr(&s.ai_overview["references"]).len() })
                        };
                        let mut m = Map::new();
                        m.insert("keyword".into(), json!(kw));
                        m.insert("features".into(), json!(s.features));
                        m.insert("count".into(), json!(s.organic_len()));
                        crate::js::put(&mut m, "check_url", s.check_url.clone());
                        m.insert("items".into(), Value::Array(items));
                        m.insert("ai_overview".into(), aio);
                        m.insert(
                            "paa".into(),
                            Value::Array(s.paa.iter().map(|p| p["question"].clone()).collect()),
                        );
                        Value::Object(m)
                    }
                    Err(e) => {
                        ctx.log(&format!("{kw}: {e}"));
                        json!({ "keyword": kw, "error": e.to_string(), "items": [] })
                    }
                };
                let _ = reports::upsert_item(ctx.id, "serp", &kw, &row);
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
            }
        })
        .await;
        Ok(json!({ "keywords": done.load(Ordering::Relaxed) }))
    });
    Ok(id)
}

/// Backlink + traffic metrics for URLs. Returns (url → metrics, in first-seen order; cost).
pub async fn analyze_urls(
    urls: &[String],
    backlinks: bool,
    traffic: bool,
    location_code: &Value,
    language_code: &Value,
    tool: &str,
) -> Result<(Vec<(String, Value)>, f64)> {
    let mut uniq: Vec<String> = Vec::new();
    for u in urls.iter().filter(|u| !u.is_empty()) {
        if !uniq.contains(u) {
            uniq.push(u.clone());
        }
    }
    let mut map: Map<String, Value> = Map::new();
    for u in &uniq {
        let host = url::Url::parse(u)
            .map_err(|_| anyhow!("Invalid URL"))?
            .host_str()
            .unwrap_or("")
            .to_string();
        let domain = host.strip_prefix("www.").unwrap_or(&host).to_string();
        map.insert(u.clone(), json!({ "url": u, "domain": domain, "page_rank": null, "domain_rank": null, "backlinks": null, "referring_domains": null, "traffic": null, "keywords": null }));
    }
    let mut cost = 0.0;
    let opts = Opts::tool(tool).cache(7 * 86400);
    let each = |results: &[Value], f: &mut dyn FnMut(&Value)| {
        for r in results {
            for it in arr(&r["items"]) {
                f(it);
            }
        }
    };
    if backlinks {
        for batch in uniq.chunks(1000) {
            let (r1, c1, _) = dfs::results(
                "/v3/backlinks/bulk_ranks/live",
                json!({ "targets": batch }),
                &opts,
            )
            .await?;
            cost += c1;
            each(&r1, &mut |it| {
                if let Some(m) = map.get_mut(&crate::js::string(&it["target"])) {
                    m["page_rank"] = it["rank"].clone();
                }
            });
            let mut domains: Vec<String> = Vec::new();
            for u in batch {
                let d = str_or(&map[u]["domain"], "");
                if !domains.contains(&d) {
                    domains.push(d);
                }
            }
            let (r1d, c2, _) = dfs::results(
                "/v3/backlinks/bulk_ranks/live",
                json!({ "targets": domains }),
                &opts,
            )
            .await?;
            cost += c2;
            let mut dr: HashMap<String, Value> = HashMap::new();
            each(&r1d, &mut |it| {
                dr.insert(
                    crate::js::string(&it["target"]),
                    or(&it["rank"], &json!(0)).clone(),
                );
            });
            for u in batch {
                let d = str_or(&map[u]["domain"], "");
                map[u]["domain_rank"] = dr.get(&d).cloned().unwrap_or(Value::Null);
            }
            let (r2, c3, _) = dfs::results(
                "/v3/backlinks/bulk_backlinks/live",
                json!({ "targets": batch }),
                &opts,
            )
            .await?;
            cost += c3;
            each(&r2, &mut |it| {
                if let Some(m) = map.get_mut(&crate::js::string(&it["target"])) {
                    m["backlinks"] = it["backlinks"].clone();
                }
            });
            let (r3, c4, _) = dfs::results(
                "/v3/backlinks/bulk_referring_domains/live",
                json!({ "targets": batch }),
                &opts,
            )
            .await?;
            cost += c4;
            each(&r3, &mut |it| {
                if let Some(m) = map.get_mut(&crate::js::string(&it["target"])) {
                    m["referring_domains"] = it["referring_domains"].clone();
                }
            });
        }
    }
    if traffic {
        for batch in uniq.chunks(1000) {
            let t = json!({ "targets": batch, "location_code": or(location_code, &json!(2840)), "language_code": or(language_code, &json!("en")), "item_types": ["organic"] });
            let (r, c, _) = dfs::results(
                "/v3/dataforseo_labs/google/bulk_traffic_estimation/live",
                t,
                &opts,
            )
            .await?;
            cost += c;
            each(&r, &mut |it| {
                if let Some(m) = map.get_mut(&crate::js::string(&it["target"])) {
                    let org = &it["metrics"]["organic"];
                    m["traffic"] =
                        db::num((crate::js::number(or(&org["etv"], &json!(0))) + 0.5).floor());
                    m["keywords"] = org["count"].clone();
                }
            });
        }
    }
    Ok((map.into_iter().collect(), cost))
}

fn bool_default_true(v: &Value) -> bool {
    if v.is_null() { true } else { util::truthy(v) }
}

async fn extractor_action(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let rep = reports::get(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
    let c: Value = serde_json::from_str(rep["config"].as_str().unwrap_or("{}"))?;
    let only: Option<Vec<Value>> = r.b("keywords").as_array().cloned();
    match r.b_str("action") {
        Some("analyze") => {
            let (bl, tr) = (
                bool_default_true(r.b("backlinks")),
                bool_default_true(r.b("traffic")),
            );
            let mut urls = Vec::new();
            for s in reports::get_items(id, Some("serp"))? {
                if let Some(o) = &only
                    && !o.contains(&s["keyword"])
                {
                    continue;
                }
                for i in arr(&s["items"]) {
                    if util::truthy(&i["url"]) {
                        urls.push(crate::js::string(&i["url"]));
                    }
                }
            }
            let existing: std::collections::HashSet<String> = reports::get_items(id, Some("url"))?
                .iter()
                .map(|u| str_or(&u["url"], ""))
                .collect();
            let mut todo: Vec<String> = Vec::new();
            for u in urls {
                if !existing.contains(&u) && !todo.contains(&u) {
                    todo.push(u);
                }
            }
            let (map, cost) = analyze_urls(
                &todo,
                bl,
                tr,
                &c["location_code"],
                &c["language_code"],
                "serp-extractor",
            )
            .await?;
            let items: Vec<(Option<String>, Value)> =
                map.into_iter().map(|(k, v)| (Some(k), v)).collect();
            reports::add_items(id, "url", &items)?;
            reports::add_cost(id, cost);
            reports::append_log(
                id,
                &format!(
                    "Analyzed {} URLs (backlinks: {}, traffic: {}), cost ${}",
                    todo.len(),
                    crate::js::str_or(r.b("backlinks"), "true"),
                    crate::js::str_or(r.b("traffic"), "true"),
                    crate::js::to_fixed(cost, 4)
                ),
            );
            ok(json!({ "analyzed": todo.len(), "cost": db::num(cost) }))
        }
        Some("metrics") => {
            let kws: Vec<String> = only
                .as_deref()
                .unwrap_or(arr(&c["keywords"]))
                .iter()
                .map(crate::js::string)
                .collect();
            let src = r
                .b_str("source")
                .map(str::to_string)
                .unwrap_or_else(|| settings::get("dfs_default_metrics_source", "labs"));
            let loc = Loc {
                location_code: c["location_code"].clone(),
                language_code: c["language_code"].clone(),
                tool: Some("serp-extractor"),
                cache_sec: None,
            };
            let (map, cost) = km::fetch(&kws, &src, &loc).await?;
            for k in &kws {
                if let Some(m) = map.get(&k.to_lowercase()) {
                    reports::upsert_item(
                        id,
                        "metrics",
                        k,
                        &json!({ "keyword": k, "volume": m["volume"], "cpc": m["cpc"], "kd": m["kd"], "intent": m["intent"], "trend": m["trend"] }),
                    )?;
                }
            }
            reports::add_cost(id, cost);
            reports::append_log(
                id,
                &format!(
                    "Keyword metrics ({src}) for {} keywords, cost ${}",
                    kws.len(),
                    crate::js::to_fixed(cost, 4)
                ),
            );
            ok(json!({ "cost": db::num(cost) }))
        }
        _ => Err(anyhow!("Unknown action").into()),
    }
}

async fn extractor_route(r: Req) -> ApiResult {
    let keywords = util::parse_lines(&r.b_nn("keywords", ""));
    if keywords.is_empty() {
        return Err(anyhow!("Paste at least one keyword").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert("keywords".into(), json!(keywords));
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert(
        "depth".into(),
        db::num(r.b_num("depth", 10.0).clamp(10.0, 100.0)),
    );
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    c.insert("method".into(), or(r.b("method"), &json!("dfs")).clone());
    c.insert("priority".into(), db::num(r.b_num("priority", 1.0)));
    ok(json!({ "id": start_extract(r.ws, Value::Object(c))? }))
}

/* ---------------- Ads Vision ---------------- */

pub fn start_ads(ws: i64, c: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&c["keywords"]).iter().map(crate::js::string).collect();
    let id = reports::create(
        ws,
        "ads-vision",
        &name_or(&c, format!("{} keywords · ads", keywords.len())),
        &c,
        keywords.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let mut opts = serp_opts(&c, 20, "ads-vision", Some(86400));
        opts.method = None;
        opts.engine = None;
        let (done, ads) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        util::p_map(keywords, 8, |kw, _| {
            let (ctx, opts, done, ads) = (&ctx, &opts, done.clone(), ads.clone());
            async move {
                if ctx.cancelled() {
                    return;
                }
                match serp::fetch(&kw, opts).await {
                    Ok(s) => {
                        ctx.cost(s.cost);
                        let shopping = s.items.iter().filter(|i| i.kind == "shopping").count();
                        let mut m = Map::new();
                        m.insert("keyword".into(), json!(kw));
                        m.insert("ads".into(), Value::Array(s.ads_json()));
                        m.insert("ads_count".into(), json!(s.ads.len()));
                        m.insert(
                            "top".into(),
                            json!(s.ads.iter().filter(|a| a.block == "top").count()),
                        );
                        m.insert(
                            "bottom".into(),
                            json!(s.ads.iter().filter(|a| a.block == "bottom").count()),
                        );
                        m.insert("shopping".into(), json!(shopping));
                        crate::js::put(&mut m, "check_url", s.check_url.clone());
                        m.insert(
                            "organic_top3".into(),
                            json!(
                                s.organic()
                                    .take(3)
                                    .map(|o| o.domain.clone())
                                    .collect::<Vec<_>>()
                            ),
                        );
                        let _ = reports::upsert_item(ctx.id, "row", &kw, &Value::Object(m));
                        ads.fetch_add(s.ads.len(), Ordering::Relaxed);
                    }
                    Err(e) => ctx.log(&format!("{kw}: {e}")),
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
            }
        })
        .await;
        Ok(json!({ "ads": ads.load(Ordering::Relaxed) }))
    });
    Ok(id)
}

async fn ads_route(r: Req) -> ApiResult {
    let keywords = util::parse_lines(&r.b_nn("keywords", ""));
    if keywords.is_empty() {
        return Err(anyhow!("Paste at least one keyword").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert("keywords".into(), json!(keywords));
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    ok(json!({ "id": start_ads(r.ws, Value::Object(c))? }))
}

/* ---------------- ad-hoc SERP routes ---------------- */

fn route_opts(r: &Req, depth: i64, tool: &str, cache: i64) -> SerpOptions {
    SerpOptions {
        location_code: Some(r.b_num("location_code", 2840.0) as i64),
        language_code: Some(r.b_or("language_code", "en")),
        device: Some(r.b_nn("device", "desktop")),
        depth: Some(depth),
        tool: Some(tool.into()),
        cache_sec: Some(cache),
        ..Default::default()
    }
}

async fn serp_route(r: Req) -> ApiResult {
    let o = route_opts(&r, r.b_num("depth", 20.0) as i64, "serp-view", 3600);
    ok(serp::fetch(&str_or(r.b("keyword"), ""), &o)
        .await?
        .to_json())
}

async fn similarity_route(r: Req) -> ApiResult {
    let (a, b) = (r.b_str("a").unwrap_or(""), r.b_str("b").unwrap_or(""));
    if a.trim().is_empty() || b.trim().is_empty() {
        return Err(anyhow!("Two keywords required").into());
    }
    let top_f = r.b_num("top", 10.0);
    let mut o = route_opts(&r, top_f.max(10.0) as i64, "serp-similarity", 86400);
    o.method = Some(r.b_nn("method", "dfs"));
    let (sa, sb) = futures::try_join!(serp::fetch(a.trim(), &o), serp::fetch(b.trim(), &o))?;
    let top = if top_f.is_nan() || top_f <= 0.0 {
        0
    } else {
        top_f as usize
    };
    let ua: Vec<&serp::SerpItem> = sa.organic().take(top).collect();
    let ub: Vec<&serp::SerpItem> = sb.organic().take(top).collect();
    let set_b: HashMap<String, i64> = ub
        .iter()
        .map(|x| (util::norm_url(x.url.as_deref()), x.position))
        .collect();
    let common: Vec<Value> = ua
        .iter()
        .filter(|x| x.url.as_ref().is_some_and(|u| !u.is_empty()) && set_b.contains_key(&util::norm_url(x.url.as_deref())))
        .map(|x| json!({ "url": x.url, "a": x.position, "b": set_b[&util::norm_url(x.url.as_deref())] }))
        .collect();
    let mut dom_a: Vec<Option<String>> = Vec::new();
    for x in &ua {
        if !dom_a.contains(&x.domain) {
            dom_a.push(x.domain.clone());
        }
    }
    let dom_b: Vec<Option<String>> = ub.iter().map(|x| x.domain.clone()).collect();
    let common_domains: Vec<Option<String>> =
        dom_a.into_iter().filter(|d| dom_b.contains(d)).collect();
    let similarity = if !ua.is_empty() && !ub.is_empty() {
        common.len() as f64 / ua.len().min(ub.len()) as f64
    } else {
        0.0
    };
    let verdict = if common.len() >= 4 {
        "Same page can target both"
    } else if common.len() >= 2 {
        "Borderline — consider one page with sections"
    } else {
        "Separate pages recommended"
    };
    let side = |kw: &Value, s: &Serp, items: &[&serp::SerpItem]| {
        let mut m = Map::new();
        m.insert("keyword".into(), kw.clone());
        m.insert(
            "items".into(),
            Value::Array(items.iter().map(|i| i.to_json()).collect()),
        );
        m.insert("features".into(), json!(s.features));
        crate::js::put(&mut m, "check_url", s.check_url.clone());
        Value::Object(m)
    };
    ok(json!({
        "a": side(r.b("a"), &sa, &ua), "b": side(r.b("b"), &sb, &ub), "commonUrls": common, "commonDomains": common_domains,
        "similarity": db::num(similarity), "cost": db::num(sa.cost + sb.cost), "verdict": verdict,
    }))
}

async fn uule_route(r: Req) -> ApiResult {
    let code = crate::js::number(r.b("location_code"));
    let loc = db::get(
        "SELECT location_name, country_iso_code FROM locations WHERE location_code=? LIMIT 1",
        params![code],
    )?;
    let canonical = match &loc {
        Some(l) => l["location_name"].as_str().map(str::to_string),
        None => r.b_str("location_name").map(str::to_string),
    }
    .ok_or_else(|| anyhow!("The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received undefined"))?;
    let gl = loc
        .as_ref()
        .and_then(|l| l["country_iso_code"].as_str())
        .map(|s| s.to_lowercase());
    let hl = r.b("language_code").as_str().map(str::to_string);
    let url = serp::google_search_url(
        &str_or(r.b("keyword"), "undefined"),
        Some(&canonical),
        hl.as_deref(),
        gl.as_deref(),
        Some(20),
        None,
    );
    ok(json!({ "url": url, "uule": serp::uule_for(&canonical), "canonical": canonical }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn twins() {
        assert_eq!(twin_key("Shoes  Best"), "best shoes");
        assert_eq!(threshold_of(&json!(4.5)), 5);
        assert_eq!(vec_from_blob(&1.5f32.to_le_bytes()), vec![1.5]);
    }
}
