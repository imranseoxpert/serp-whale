//! Ports of src/lib/tools/{keyword-explorer,keyword-lists,bulk-metrics}.ts and the routes
//! keyword-explorer, keyword-lists(+[id]), bulk-keyword-metrics, search-intent, ai/{explain,filter,seeds}.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, or, str_or};
use crate::keyword_metrics::{self as km, Loc};
use crate::routes::core::id_of;
use crate::{ai, db, reports, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::{get, post};
use regex::Regex;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;

pub fn router() -> Router {
    Router::new()
        .route("/api/keyword-explorer", post(explorer_route))
        .route(
            "/api/keyword-lists",
            get(lists_get)
                .post(lists_post)
                .patch(lists_patch)
                .delete(lists_delete),
        )
        .route("/api/keyword-lists/{id}", get(list_get).post(list_post))
        .route("/api/bulk-keyword-metrics", post(bulk_route))
        .route("/api/search-intent", post(intent_route))
        .route("/api/ai/explain", post(ai_explain))
        .route("/api/ai/filter", post(ai_filter))
        .route("/api/ai/seeds", post(ai_seeds))
}

/* ---------------- keyword explorer ---------------- */

static Q_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u)^(how|what|why|when|where|who|which|whom|whose|can|could|does|do|did|is|are|was|were|should|will|would|vs)\b").unwrap()
});

/// JS `s.split(/\s+/).length` (empty leading/trailing parts count).
pub fn split_ws_len(s: &str) -> usize {
    static WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
    WS.split(s).count()
}

/// Month-over-month change from a `monthly_searches` array.
pub fn mom_of(trend: &[Value]) -> Value {
    if trend.len() < 2 {
        return Value::Null;
    }
    let mut sorted = trend.to_vec();
    sorted.sort_by(|a, b| {
        let d = crate::js::number(&a["year"]) - crate::js::number(&b["year"]);
        let d = if d != 0.0 {
            d
        } else {
            crate::js::number(&a["month"]) - crate::js::number(&b["month"])
        };
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let last = crate::js::number(&sorted[sorted.len() - 1]["search_volume"]);
    let prev = crate::js::number(&sorted[sorted.len() - 2]["search_volume"]);
    if prev != 0.0 && !prev.is_nan() {
        db::num((last - prev) / prev)
    } else {
        Value::Null
    }
}

pub fn from_labs_item(it: &Value) -> Value {
    let kd = or(&it["keyword_data"], it);
    let ki = &kd["keyword_info"];
    let trend = if ki["monthly_searches"].is_array() {
        ki["monthly_searches"].clone()
    } else {
        Value::Null
    };
    let mom = trend.as_array().map(|t| mom_of(t)).unwrap_or(Value::Null);
    let keyword = str_or(or(&kd["keyword"], &it["keyword"]), "");
    let wc = keyword.split_whitespace().count();
    json!({
        "keyword": keyword, "volume": ki["search_volume"], "cpc": ki["cpc"], "kd": kd["keyword_properties"]["keyword_difficulty"],
        "intent": kd["search_intent_info"]["main_intent"], "competition": ki["competition"], "trend": trend, "mom": mom,
        "serp_count": kd["serp_info"]["se_results_count"], "word_count": wc,
    })
}

pub struct ExploreArgs {
    pub seed: String,
    pub mode: String,
    pub engine: String,
    pub location_code: f64,
    pub language_code: String,
    pub limit: f64,
}

/// `arr.slice(0, n)` length for a JS number.
fn limit_len(n: f64) -> usize {
    if n.is_nan() || n <= 0.0 {
        0
    } else {
        n as usize
    }
}

/// Returns `{rows, cost, seedRow}`.
pub async fn explore(o: &ExploreArgs) -> Result<Value> {
    if o.engine == "bing" {
        return explore_bing(o).await;
    }
    let base = "/v3/dataforseo_labs/google";
    let limit = o.limit.min(1000.0);
    let common = |m: &mut Map<String, Value>| {
        m.insert("location_code".into(), db::num(o.location_code));
        m.insert("language_code".into(), json!(o.language_code));
        m.insert("limit".into(), db::num(limit));
        m.insert("include_serp_info".into(), json!(false));
    };
    let opts = Opts::tool("keyword-explorer").cache(86400);
    let mut rows: Vec<Value> = Vec::new();
    let mut cost = 0.0;
    if o.mode == "related" || o.mode == "ideas" {
        let mut t = Map::new();
        let path = if o.mode == "related" {
            t.insert("keyword".into(), json!(o.seed));
            t.insert("depth".into(), json!(2));
            "related_keywords"
        } else {
            t.insert("keywords".into(), json!([o.seed]));
            "keyword_ideas"
        };
        common(&mut t);
        let (results, c, _) =
            dfs::results(&format!("{base}/{path}/live"), Value::Object(t), &opts).await?;
        cost += c;
        for r in &results {
            rows.extend(arr(&r["items"]).iter().map(from_labs_item));
        }
    } else {
        let mut t = Map::new();
        t.insert("keyword".into(), json!(o.seed));
        t.insert("include_seed_keyword".into(), json!(true));
        common(&mut t);
        if o.mode == "questions" {
            t.insert(
                "filters".into(),
                json!([[
                    "keyword",
                    "regex",
                    "^(how|what|why|when|where|who|which|can|does|do|is|are|should|will|would) "
                ]]),
            );
        }
        if o.mode == "longtail" {
            t.insert(
                "filters".into(),
                json!([["keyword_properties.words_count", ">=", 4]]),
            );
            t.insert(
                "order_by".into(),
                json!(["keyword_info.search_volume,desc"]),
            );
        }
        let (results, c, _) = dfs::results(
            &format!("{base}/keyword_suggestions/live"),
            Value::Object(t),
            &opts,
        )
        .await?;
        cost += c;
        for r in &results {
            if util::truthy(&r["seed_keyword_data"]) {
                rows.push(from_labs_item(&r["seed_keyword_data"]));
            }
            rows.extend(arr(&r["items"]).iter().map(from_labs_item));
        }
        if o.mode == "questions" {
            rows.retain(|r| Q_RE.is_match(r["keyword"].as_str().unwrap_or("")));
        }
        if o.mode == "longtail" {
            rows.retain(|r| r["word_count"].as_u64().unwrap_or(0) >= 4);
            rows.truncate(limit_len(o.limit));
        }
    }
    let mut seen = std::collections::HashSet::new();
    rows.retain(|r| {
        let k = r["keyword"].as_str().unwrap_or("");
        !k.is_empty() && seen.insert(k.to_string())
    });
    let seed_l = o.seed.to_lowercase();
    let seed_row = rows
        .iter()
        .find(|r| r["keyword"].as_str().unwrap_or("").to_lowercase() == seed_l)
        .cloned()
        .unwrap_or(Value::Null);
    Ok(json!({ "rows": rows, "cost": db::num(cost), "seedRow": seed_row }))
}

async fn explore_bing(o: &ExploreArgs) -> Result<Value> {
    let lang = if ["en", "fr", "de"].contains(&o.language_code.as_str()) {
        o.language_code.as_str()
    } else {
        "en"
    };
    let t = json!({ "keywords": [o.seed], "location_code": db::num(o.location_code), "language_code": lang, "sort_by": "search_volume" });
    let (results, cost, _) = dfs::results(
        "/v3/keywords_data/bing/keywords_for_keywords/live",
        t,
        &Opts::tool("keyword-explorer").cache(86400),
    )
    .await?;
    let mut rows: Vec<Value> = results
        .iter()
        .map(|r| {
            let trend = r["monthly_searches"].clone();
            let mom = trend.as_array().map(|t| mom_of(t)).unwrap_or(Value::Null);
            let keyword = crate::js::string(or(&r["keyword"], &json!("undefined")));
            json!({ "keyword": keyword, "volume": r["search_volume"], "cpc": r["cpc"], "kd": null, "intent": null, "competition": r["competition"], "trend": trend, "mom": mom, "word_count": split_ws_len(&keyword) })
        })
        .collect();
    if o.mode == "questions" {
        rows.retain(|r| Q_RE.is_match(r["keyword"].as_str().unwrap_or("")));
    }
    if o.mode == "longtail" {
        rows.retain(|r| r["word_count"].as_u64().unwrap_or(0) >= 4);
    }
    rows.truncate(limit_len(o.limit));
    let seed_l = o.seed.to_lowercase();
    let seed_row = rows
        .iter()
        .find(|r| r["keyword"].as_str() == Some(seed_l.as_str()))
        .cloned()
        .unwrap_or(Value::Null);
    Ok(json!({ "rows": rows, "cost": db::num(cost), "seedRow": seed_row }))
}

pub async fn overview(
    keywords: &[Value],
    engine: &str,
    location_code: f64,
    language_code: &str,
) -> Result<Value> {
    let kws: Vec<Value> = keywords.iter().take(700).cloned().collect();
    let t = json!({ "keywords": kws, "location_code": db::num(location_code), "language_code": language_code, "include_serp_info": true });
    let (results, cost, _) = dfs::results(
        &format!("/v3/dataforseo_labs/{engine}/keyword_overview/live"),
        t,
        &Opts::tool("keyword-explorer").cache(86400),
    )
    .await?;
    let rows: Vec<Value> = results
        .iter()
        .flat_map(|r| {
            arr(&r["items"])
                .iter()
                .map(from_labs_item)
                .collect::<Vec<_>>()
        })
        .collect();
    Ok(json!({ "rows": rows, "cost": db::num(cost) }))
}

async fn explorer_route(r: Req) -> ApiResult {
    let engine = r.b_nn("engine", "google");
    let location_code = r.b_num("location_code", 2840.0);
    let language_code = r.b_or("language_code", "en");
    if r.b_str("mode") == Some("overview") {
        let kws = match r.b("keywords").as_array() {
            Some(a) => a.clone(),
            None => vec![r.b("seed").clone()],
        };
        return ok(overview(&kws, &engine, location_code, &language_code).await?);
    }
    let seed = r.b_str("seed").map(str::trim).unwrap_or("");
    if seed.is_empty() {
        return Err(anyhow!("Seed keyword required").into());
    }
    let args = ExploreArgs {
        seed: seed.to_string(),
        mode: r.b_nn("mode", "suggestions"),
        engine,
        location_code,
        language_code,
        limit: r.b_num("limit", 300.0),
    };
    ok(explore(&args).await?)
}

/* ---------------- keyword lists ---------------- */

pub fn lists(ws: i64) -> Result<Vec<Value>> {
    db::all(
        "SELECT l.*, (SELECT COUNT(*) FROM keywords k WHERE k.list_id=l.id) count FROM keyword_lists l WHERE workspace_id=? ORDER BY name",
        params![ws],
    )
}

pub fn create_list(
    ws: i64,
    name: &str,
    location_code: f64,
    location_name: &str,
    language_code: &str,
) -> Result<i64> {
    Ok(db::run(
        "INSERT INTO keyword_lists (workspace_id, name, location_code, location_name, language_code) VALUES (?,?,?,?,?)",
        params![ws, name, db::sql(&db::num(location_code)), location_name, language_code],
    )?
    .1)
}

fn keyword_text(k: &Value) -> Result<String> {
    match &k["keyword"] {
        Value::String(s) => Ok(s.trim().to_lowercase()),
        _ => bail!("Cannot read properties of undefined (reading 'trim')"),
    }
}

fn add_in(t: &rusqlite::Connection, list_id: i64, kws: &[Value]) -> Result<i64> {
    let mut added = 0;
    let mut st = t.prepare_cached("INSERT OR IGNORE INTO keywords (list_id, keyword, volume, cpc, kd, intent, competition, trend, tags, source) VALUES (?,?,?,?,?,?,?,?,?,?)")?;
    for k in kws {
        let kw = keyword_text(k)?;
        if kw.is_empty() {
            continue;
        }
        let trend = if util::truthy(&k["trend"]) {
            Some(k["trend"].to_string())
        } else {
            None
        };
        let tags = if k["tags"].is_null() {
            "[]".to_string()
        } else {
            k["tags"].to_string()
        };
        let n = st.execute(params![
            list_id,
            kw,
            db::sql(&k["volume"]),
            db::sql(&k["cpc"]),
            db::sql(&k["kd"]),
            db::sql(&k["intent"]),
            db::sql(&k["competition"]),
            trend,
            tags,
            db::sql(&k["source"])
        ])?;
        added += n as i64;
    }
    Ok(added)
}

/// `addKeywords`: duplicates skipped. Returns `{added, skipped}`.
pub fn add_keywords(list_id: i64, kws: &[Value]) -> Result<Value> {
    let added = db::tx(|t| add_in(t, list_id, kws))?;
    Ok(json!({ "added": added, "skipped": kws.len() as i64 - added }))
}

/// `mapKeywordData`: external values override; unknown keywords are added.
pub fn map_keyword_data(list_id: i64, rows: &[Value]) -> Result<i64> {
    db::tx(|t| {
        let mut n = 0;
        for r in rows {
            let kw = keyword_text(r)?;
            let ex: Option<(i64, String)> = t
                .prepare_cached(
                    "SELECT id, tags FROM keywords WHERE list_id=? AND lower(keyword)=?",
                )?
                .query_row(params![list_id, kw], |row| {
                    Ok((
                        row.get(0)?,
                        row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ))
                })
                .ok();
            let Some((id, tags)) = ex else {
                add_in(t, list_id, std::slice::from_ref(r))?;
                n += 1;
                continue;
            };
            let mut all: Vec<Value> = serde_json::from_str::<Vec<Value>>(&tags).unwrap_or_default();
            for x in arr(&r["tags"]) {
                if !all.contains(x) {
                    all.push(x.clone());
                }
            }
            t.prepare_cached("UPDATE keywords SET volume=COALESCE(?,volume), cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), tags=?, updated_at=? WHERE id=?")?
                .execute(params![db::sql(&r["volume"]), db::sql(&r["cpc"]), db::sql(&r["kd"]), db::sql(&r["intent"]), Value::Array(all).to_string(), db::now_iso(), id])?;
            n += 1;
        }
        Ok(n)
    })
}

pub async fn check_list_metrics(
    list_id: i64,
    ids: Option<Vec<Value>>,
    source: Option<String>,
) -> Result<Value> {
    let list = db::get("SELECT * FROM keyword_lists WHERE id=?", params![list_id])?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'location_code')"))?;
    let rows = match ids.filter(|i| !i.is_empty()) {
        Some(ids) => {
            let marks = vec!["?"; ids.len()].join(",");
            let mut p: Vec<rusqlite::types::Value> = vec![list_id.into()];
            p.extend(ids.iter().map(db::sql));
            db::all(
                &format!("SELECT id, keyword FROM keywords WHERE list_id=? AND id IN ({marks})"),
                rusqlite::params_from_iter(p),
            )?
        }
        None => db::all(
            "SELECT id, keyword FROM keywords WHERE list_id=?",
            params![list_id],
        )?,
    };
    let src = source.unwrap_or_else(|| settings::get("dfs_default_metrics_source", "labs"));
    let kws: Vec<String> = rows.iter().map(|r| str_or(&r["keyword"], "")).collect();
    let loc = Loc {
        location_code: list["location_code"].clone(),
        language_code: list["language_code"].clone(),
        tool: Some("saved-keywords"),
        cache_sec: None,
    };
    let (map, cost) = km::fetch(&kws, &src, &loc).await?;
    let updated = db::tx(|t| {
        let mut st = t.prepare_cached("UPDATE keywords SET volume=?, cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), competition=COALESCE(?,competition), trend=COALESCE(?,trend), source=?, updated_at=? WHERE id=?")?;
        let mut n = 0;
        for r in &rows {
            let Some(m) = map.get(&str_or(&r["keyword"], "").to_lowercase()) else {
                continue;
            };
            let trend = if util::truthy(&m["trend"]) {
                Some(m["trend"].to_string())
            } else {
                None
            };
            st.execute(params![
                db::sql(&m["volume"]),
                db::sql(&m["cpc"]),
                db::sql(&m["kd"]),
                db::sql(&m["intent"]),
                db::sql(&m["competition"]),
                trend,
                src,
                db::now_iso(),
                db::sql(&r["id"])
            ])?;
            n += 1;
        }
        Ok(n)
    })?;
    Ok(json!({ "updated": updated, "cost": db::num(cost) }))
}

async fn lists_get(r: Req) -> ApiResult {
    ok(json!(lists(r.ws)?))
}

async fn lists_post(r: Req) -> ApiResult {
    let name = r.b_str("name").map(str::trim).unwrap_or("");
    if name.is_empty() {
        return Err(anyhow!("Name required").into());
    }
    let id = create_list(
        r.ws,
        name,
        r.b_num("location_code", 2840.0),
        &r.b_nn("location_name", "United States"),
        &r.b_nn("language_code", "en"),
    )?;
    ok(json!({ "id": id }))
}

async fn lists_patch(r: Req) -> ApiResult {
    db::run(
        "UPDATE keyword_lists SET name=? WHERE id=?",
        params![db::sql(r.b("name")), db::sql(r.b("id"))],
    )?;
    ok(json!({ "ok": true }))
}

async fn lists_delete(r: Req) -> ApiResult {
    let id = r.q_num("id", f64::NAN);
    db::run("DELETE FROM keywords WHERE list_id=?", params![id])?;
    db::run("DELETE FROM keyword_lists WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

async fn list_get(Path(id): Path<String>, _r: Req) -> ApiResult {
    let id = id_of(&id);
    let Some(list) = db::get("SELECT * FROM keyword_lists WHERE id=?", params![id])? else {
        return Err(anyhow!("List not found").into());
    };
    let rows: Vec<Value> = db::all(
        "SELECT * FROM keywords WHERE list_id=? ORDER BY keyword",
        params![id],
    )?
    .into_iter()
    .map(|mut k| {
        k["tags"] = db::j(&k["tags"], json!([]));
        k["trend"] = if util::truthy(&k["trend"]) {
            db::j(&k["trend"], Value::Null)
        } else {
            Value::Null
        };
        k
    })
    .collect();
    ok(json!({ "list": list, "keywords": rows }))
}

async fn list_post(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let ids = arr(r.b("ids")).to_vec();
    match r.b_str("action") {
        Some("add") => ok(add_keywords(id, arr(r.b("keywords")))?),
        Some("remove") => {
            for kid in &ids {
                db::run(
                    "DELETE FROM keywords WHERE id=? AND list_id=?",
                    params![db::sql(kid), id],
                )?;
            }
            ok(json!({ "removed": if r.b("ids").is_null() { 0 } else { ids.len() } }))
        }
        Some("tags") => {
            let add = arr(r.b("add"));
            let remove = arr(r.b("remove"));
            for kid in &ids {
                let Some(row) = db::get(
                    "SELECT tags FROM keywords WHERE id=?",
                    params![db::sql(kid)],
                )?
                else {
                    continue;
                };
                let mut tags: Vec<Value> = db::j(&row["tags"], json!([]))
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                for a in add {
                    if !tags.contains(a) {
                        tags.push(a.clone());
                    }
                }
                tags.retain(|t| !remove.contains(t));
                db::run(
                    "UPDATE keywords SET tags=? WHERE id=?",
                    params![Value::Array(tags).to_string(), db::sql(kid)],
                )?;
            }
            ok(json!({ "ok": true }))
        }
        Some("metrics") => ok(check_list_metrics(
            id,
            r.b("ids").as_array().cloned(),
            r.b_str("source").map(str::to_string),
        )
        .await?),
        Some("map") => ok(json!({ "mapped": map_keyword_data(id, arr(r.b("rows")))? })),
        _ => Err(anyhow!("Unknown action").into()),
    }
}

/* ---------------- bulk metrics & search intent ---------------- */

pub fn start_bulk_metrics(ws: i64, cfg: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&cfg["keywords"])
        .iter()
        .map(crate::js::string)
        .collect();
    let source = str_or(&cfg["source"], "labs");
    let name = if util::truthy(&cfg["name"]) {
        crate::js::string(&cfg["name"])
    } else {
        format!("{} keywords · {source}", keywords.len())
    };
    let id = reports::create(
        ws,
        "bulk-keyword-metrics",
        &name,
        &cfg,
        keywords.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let mut done = 0;
        let n = keywords.len();
        let loc = Loc {
            location_code: cfg["location_code"].clone(),
            language_code: cfg["language_code"].clone(),
            tool: Some("bulk-keyword-metrics"),
            cache_sec: None,
        };
        for batch in keywords.chunks(700) {
            if ctx.cancelled() {
                break;
            }
            let (map, cost) = km::fetch(batch, &source, &loc).await?;
            ctx.cost(cost);
            let mut intents = Map::new();
            if util::truthy(&cfg["intent"]) && source != "labs" {
                let (m, c) = km::fetch_search_intent(
                    batch,
                    &cfg["language_code"],
                    Some("bulk-keyword-metrics"),
                )
                .await?;
                ctx.cost(c);
                intents = m;
            }
            let items: Vec<(Option<String>, Value)> = batch
                .iter()
                .map(|k| {
                    let lk = k.to_lowercase();
                    let m = map.get(&lk);
                    let g = |f: &str| m.map(|m| m[f].clone()).unwrap_or(Value::Null);
                    let intent = if !g("intent").is_null() { g("intent") } else { intents.get(&lk).map(|i| i["intent"].clone()).unwrap_or(Value::Null) };
                    (Some(k.clone()), json!({ "keyword": k, "volume": g("volume"), "cpc": g("cpc"), "kd": g("kd"), "intent": intent, "competition": g("competition"), "trend": g("trend"), "source": source, "found": m.is_some() }))
                })
                .collect();
            reports::add_items(ctx.id, "row", &items)?;
            done += batch.len();
            ctx.progress(done as i64, None);
            ctx.log(&format!(
                "Checked {done}/{n} (cost so far ${})",
                crate::js::to_fixed(cost, 4)
            ));
        }
        Ok(json!({ "checked": done }))
    });
    Ok(id)
}

pub fn start_search_intent(ws: i64, cfg: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&cfg["keywords"])
        .iter()
        .map(crate::js::string)
        .collect();
    let name = if util::truthy(&cfg["name"]) {
        crate::js::string(&cfg["name"])
    } else {
        format!("{} keywords · intent", keywords.len())
    };
    let id = reports::create(ws, "search-intent", &name, &cfg, keywords.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let mut done = 0;
        for batch in keywords.chunks(1000) {
            if ctx.cancelled() {
                break;
            }
            let (map, cost) =
                km::fetch_search_intent(batch, &cfg["language_code"], Some("search-intent"))
                    .await?;
            ctx.cost(cost);
            let items: Vec<(Option<String>, Value)> = batch
                .iter()
                .map(|k| {
                    let m = map.get(&k.to_lowercase());
                    let g = |f: &str| m.map(|m| m[f].clone()).unwrap_or(Value::Null);
                    let sec = m.map(|m| or(&m["secondary"], &json!([])).clone()).unwrap_or(json!([]));
                    (Some(k.clone()), json!({ "keyword": k, "intent": g("intent"), "probability": g("probability"), "secondary": sec }))
                })
                .collect();
            reports::add_items(ctx.id, "row", &items)?;
            done += batch.len();
            ctx.progress(done as i64, None);
        }
        let mut counts = Map::new();
        for it in reports::get_items(ctx.id, Some("row"))? {
            let k = str_or(&it["intent"], "unknown");
            let c = counts.get(&k).and_then(|v| v.as_i64()).unwrap_or(0);
            counts.insert(k, json!(c + 1));
        }
        Ok(Value::Object(counts))
    });
    Ok(id)
}

async fn bulk_route(r: Req) -> ApiResult {
    let keywords = util::parse_lines(&r.b_nn("keywords", ""));
    if keywords.is_empty() {
        return Err(anyhow!("Paste at least one keyword").into());
    }
    let mut cfg = Map::new();
    crate::js::put(&mut cfg, "name", r.body.get("name").cloned());
    cfg.insert("keywords".into(), json!(keywords));
    cfg.insert("source".into(), or(r.b("source"), &json!("labs")).clone());
    cfg.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    cfg.insert(
        "location_name".into(),
        or(r.b("location_name"), &json!("")).clone(),
    );
    cfg.insert("language_code".into(), json!(r.b_or("language_code", "en")));
    cfg.insert("intent".into(), json!(util::truthy(r.b("intent"))));
    ok(json!({ "id": start_bulk_metrics(r.ws, Value::Object(cfg))? }))
}

async fn intent_route(r: Req) -> ApiResult {
    let keywords = util::parse_lines(&r.b_nn("keywords", ""));
    if keywords.is_empty() {
        return Err(anyhow!("Paste at least one keyword").into());
    }
    let mut cfg = Map::new();
    crate::js::put(&mut cfg, "name", r.body.get("name").cloned());
    cfg.insert("keywords".into(), json!(keywords));
    cfg.insert("language_code".into(), json!(r.b_or("language_code", "en")));
    ok(json!({ "id": start_search_intent(r.ws, Value::Object(cfg))? }))
}

/* ---------------- AI helper routes ---------------- */

/// JS `s.slice(0, n)` (UTF-16 units).
pub fn slice16(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<u16>>())
}

async fn ai_explain(r: Req) -> ApiResult {
    let context = slice16(
        r.b_str("context")
            .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'slice')"))?,
        12000,
    );
    let text = ai::complete(ai::Ask {
        system: Some("You are a senior SEO analyst. Be specific, concise and practical. Use short paragraphs or bullets. Mention likely causes (algorithm updates, SERP feature changes, seasonality, cannibalization, content changes) and concrete next steps."),
        prompt: &context,
        max_tokens: Some(800),
        ..Default::default()
    })
    .await?;
    ok(json!({ "text": text }))
}

async fn ai_filter(r: Req) -> ApiResult {
    let text = str_or(r.b("text"), "undefined");
    let prompt = format!(
        r#"Convert this plain-English Search Console filter into JSON with optional keys: query (string), queryMode (contains|not_contains|exact|regex), page (string), pageMode (contains|not_contains|exact|regex), minImpressions (number as string), posMin, posMax (numbers as strings). Use regex when the user describes a pattern (e.g. questions → "^(how|what|why|when|where|who|which)\\b"). Request: "{text}". Return JSON only."#
    );
    let out = ai::complete(ai::Ask {
        prompt: &prompt,
        json: true,
        max_tokens: Some(300),
        temperature: Some(0.0),
        ..Default::default()
    })
    .await?;
    ok(json!({ "filter": ai::parse_json_loose(&out)? }))
}

async fn ai_seeds(r: Req) -> ApiResult {
    let n = if r.b("count").is_null() {
        20.0
    } else {
        crate::js::number(r.b("count"))
    }
    .min(50.0);
    let n = crate::js::number_to_string(n);
    let prompt = if util::truthy(r.b("template")) {
        format!(
            r#"Give {n} short values to fill the {{slot}} in this keyword template: "{}". Return JSON {{"values":[...]}} only."#,
            crate::js::string(r.b("template"))
        )
    } else {
        let topic = if util::truthy(r.b("topic")) {
            format!(" in the context of {}", crate::js::string(r.b("topic")))
        } else {
            String::new()
        };
        format!(
            r#"Give {n} related seed keywords for "{}"{topic}. Short, 1–4 words each, no numbering. Return JSON {{"seeds":[...]}} only."#,
            str_or(r.b("keyword"), "undefined")
        )
    };
    let out = ai::complete(ai::Ask {
        prompt: &prompt,
        json: true,
        max_tokens: Some(1500),
        ..Default::default()
    })
    .await?;
    let j = ai::parse_json_loose(&out)?;
    let list = or(or(&j["seeds"], &j["values"]), &json!([])).clone();
    let seeds: Vec<String> = arr(&list)
        .iter()
        .map(|s| crate::js::string(s).trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    ok(json!({ "seeds": seeds }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn labs_rows() {
        let it = json!({"keyword_data": {"keyword": "best  shoes", "keyword_info": {"search_volume": 100, "monthly_searches": [
            {"year": 2026, "month": 2, "search_volume": 120}, {"year": 2026, "month": 1, "search_volume": 100}]}}});
        let r = from_labs_item(&it);
        assert_eq!(r["word_count"], 2);
        assert_eq!(r["mom"], json!(0.2));
        assert_eq!(r["kd"], Value::Null);
        assert!(Q_RE.is_match("How to tie"));
        assert!(!Q_RE.is_match("however"));
        assert_eq!(split_ws_len(" a b"), 3);
    }
}
