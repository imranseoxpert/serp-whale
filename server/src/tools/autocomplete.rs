//! Ports of src/lib/tools/{autocomplete,paa}.ts, src/lib/shared/autocomplete.ts and the routes
//! autocomplete(+[id]) and paa.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, or, str_or};
use crate::keyword_metrics::{self as km, Loc};
use crate::routes::core::id_of;
use crate::serp::{self, SerpOptions};
use crate::{db, reports, settings, util};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::extract::Path;
use axum::routing::post;
use regex::Regex;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub fn router() -> Router {
    Router::new()
        .route("/api/autocomplete", post(auto_route))
        .route("/api/autocomplete/{id}", post(auto_metrics_route))
        .route("/api/paa", post(paa_route))
}

pub const AMAZON_STORES: &[(&str, &str, &str)] = &[
    ("US", "ATVPDKIKX0DER", "completion.amazon.com"),
    ("GB", "A1F83G8C2ARO7P", "completion.amazon.co.uk"),
    ("DE", "A1PA6795UKMFR9", "completion.amazon.de"),
    ("CA", "A2EUQ1WTGCTBG2", "completion.amazon.ca"),
    ("FR", "A13V1IB3VIYZZH", "completion.amazon.fr"),
    ("IT", "APJ6JRA9NG5V4", "completion.amazon.it"),
    ("ES", "A1RKKUPIHCS9HS", "completion.amazon.es"),
    ("IN", "A21TJRUUN4KGV", "completion.amazon.in"),
    ("JP", "A1VC38T7YXB528", "completion.amazon.co.jp"),
    ("AU", "A39IBJ37TRP1C6", "completion.amazon.com.au"),
    ("MX", "A1AM78C64UM0Y8", "completion.amazon.com.mx"),
    ("BR", "A2Q3Y263D00KWC", "completion.amazon.com.br"),
    ("NL", "A1805IZSGTT6HS", "completion.amazon.nl"),
    ("AE", "A2VIGQ35RCS4UG", "completion.amazon.ae"),
    ("SG", "A19VAU5U5O7RUS", "completion.amazon.sg"),
    ("SA", "A17E79C6D8DWNP", "completion.amazon.sa"),
    ("SE", "A2NODRKZP88ZB9", "completion.amazon.se"),
    ("PL", "A1C3SOZRARQ6R3", "completion.amazon.pl"),
    ("TR", "A33AVAJ2PDY3EV", "completion.amazon.com.tr"),
    ("EG", "ARBP9OOSHTCHU", "completion.amazon.eg"),
];

pub const QUESTION_MODIFIERS: &[&str] = &[
    "how",
    "how to",
    "how do",
    "how does",
    "how can",
    "how much",
    "how many",
    "how long",
    "how often",
    "what",
    "what is",
    "what are",
    "what does",
    "why",
    "why is",
    "why do",
    "when",
    "when to",
    "where",
    "where to",
    "who",
    "which",
    "can",
    "can you",
    "can i",
    "do",
    "does",
    "is",
    "are",
    "should",
    "should i",
    "will",
    "would",
    "best",
    "top",
    "cheap",
    "free",
    "near me",
    "online",
    "for beginners",
    "for sale",
    "price",
    "cost",
    "review",
    "reviews",
    "alternative",
    "alternatives",
    "vs",
    "versus",
    "or",
    "compared to",
    "like",
    "similar to",
    "with",
    "without",
    "for",
    "to",
    "near",
    "and",
    "in",
    "on",
    "at",
    "from",
    "about",
    "is it worth",
    "pros and cons",
    "benefits",
    "problems",
    "issues",
    "tips",
    "guide",
    "tutorial",
    "examples",
    "ideas",
    "checklist",
    "template",
    "meaning",
    "definition",
    "statistics",
    "trends",
];

fn squash_spaces(s: &str) -> String {
    crate::scrape::squash(s)
}

/// Expand a seed into lookups. `*` marks wildcard slots.
pub fn expand_seed(seed: &str, letters: bool, questions: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |s: String| {
        if !out.contains(&s) {
            out.push(s);
        }
    };
    if seed.contains('*') {
        for ch in ('a'..='z').chain('0'..='9') {
            add(squash_spaces(&seed.replace('*', &ch.to_string())));
        }
        add(squash_spaces(&seed.replace('*', "")));
        return out;
    }
    add(seed.to_string());
    if letters {
        for ch in 'a'..='z' {
            add(format!("{seed} {ch}"));
            add(format!("{ch} {seed}"));
        }
    }
    if questions {
        for m in QUESTION_MODIFIERS {
            add(format!("{m} {seed}"));
            add(format!("{seed} {m}"));
        }
    }
    out
}

async fn fetch_json(url: &str) -> Value {
    let r = async {
        let r = crate::scrape::client()
            .get(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await?;
        Ok::<_, anyhow::Error>(r.text().await?)
    }
    .await;
    r.ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null)
}

fn with_query(base: &str, pairs: &[(&str, String)]) -> String {
    let mut u = url::Url::parse(base).expect("static url");
    u.query_pairs_mut()
        .extend_pairs(pairs.iter().map(|(k, v)| (*k, v.as_str())));
    u.to_string()
}

/// Suggestions for one query; empty on any failure.
pub async fn suggest(
    q: &str,
    engine: &str,
    gl: Option<&str>,
    hl: Option<&str>,
    amazon: Option<&str>,
) -> Vec<String> {
    if engine == "google" || engine == "youtube" {
        let mut p = vec![
            ("client", "firefox".to_string()),
            ("q", q.to_string()),
            ("hl", hl.unwrap_or("en").to_string()),
            ("gl", gl.unwrap_or("us").to_lowercase()),
        ];
        if engine == "youtube" {
            p.push(("ds", "yt".into()));
        }
        let j = fetch_json(&with_query(
            "https://suggestqueries.google.com/complete/search",
            &p,
        ))
        .await;
        return arr(&j[1])
            .iter()
            .map(|s| {
                if s.is_array() {
                    crate::js::str_or(&s[0], "undefined")
                } else {
                    crate::js::string(s)
                }
            })
            .collect();
    }
    if engine == "bing" {
        let p = vec![
            ("query", q.to_string()),
            (
                "mkt",
                format!(
                    "{}-{}",
                    hl.unwrap_or("en"),
                    gl.unwrap_or("US").to_uppercase()
                ),
            ),
        ];
        let j = fetch_json(&with_query("https://api.bing.com/osjson.aspx", &p)).await;
        return arr(&j[1]).iter().map(crate::js::string).collect();
    }
    let key = amazon.unwrap_or("US");
    let (_, mid, host) = AMAZON_STORES
        .iter()
        .find(|s| s.0 == key)
        .copied()
        .unwrap_or(AMAZON_STORES[0]);
    let p = vec![
        ("mid", mid.to_string()),
        ("alias", "aps".into()),
        ("prefix", q.to_string()),
        ("limit", "11".into()),
        ("suggestion-type", "KEYWORD".into()),
    ];
    let j = fetch_json(&with_query(
        &format!("https://{host}/api/2017/suggestions"),
        &p,
    ))
    .await;
    arr(&j["suggestions"])
        .iter()
        .map(|s| crate::js::str_or(&s["value"], "undefined"))
        .collect()
}

fn opt<'a>(c: &'a Value, k: &str) -> Option<&'a str> {
    c[k].as_str()
}

pub fn start_autocomplete(ws: i64, c: Value) -> Result<i64> {
    let seeds: Vec<String> = arr(&c["seeds"]).iter().map(crate::js::string).collect();
    let (letters, questions) = (util::truthy(&c["letters"]), util::truthy(&c["questions"]));
    let lookups: Vec<(String, String)> = seeds
        .iter()
        .flat_map(|s| {
            expand_seed(s, letters, questions)
                .into_iter()
                .map(move |q| (s.clone(), q))
        })
        .collect();
    let engine = str_or(&c["engine"], "undefined");
    let name = if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        format!("{} seeds · {engine}", seeds.len())
    };
    let id = reports::create(ws, "autocomplete", &name, &c, lookups.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let found: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
        let (done, failures, excluded) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicUsize::new(0)),
        );
        let ex: Vec<Regex> = arr(&c["exclude"])
            .iter()
            .map(|e| crate::js::string(e).to_lowercase())
            .filter(|e| !e.is_empty())
            .filter_map(|e| Regex::new(&format!(r"(?-u:\b){}(?-u:\b)", regex::escape(&e))).ok())
            .collect();
        let patterns: Vec<Regex> = seeds
            .iter()
            .filter(|s| s.contains('*'))
            .filter_map(|s| {
                Regex::new(&format!(
                    "^{}$",
                    s.to_lowercase()
                        .split('*')
                        .map(|p| regex::escape(p.trim()))
                        .collect::<Vec<_>>()
                        .join(".+")
                ))
                .ok()
            })
            .collect();
        let workers = {
            let w = crate::js::number(&c["workers"]);
            if util::truthy(&c["workers"]) && w.is_finite() {
                w
            } else {
                5.0
            }
        }
        .clamp(1.0, 50.0) as usize;
        let (gl, hl, amazon) = (
            opt(&c, "country_iso").map(str::to_string),
            opt(&c, "language_code").map(str::to_string),
            opt(&c, "amazon_store").map(str::to_string),
        );
        let total = lookups.len();
        util::p_map(lookups, workers, |(seed, q), _| {
            let (found, done, failures, excluded, ex, patterns, ctx, engine, gl, hl, amazon) = (
                found.clone(),
                done.clone(),
                failures.clone(),
                excluded.clone(),
                &ex,
                &patterns,
                &ctx,
                &engine,
                &gl,
                &hl,
                &amazon,
            );
            async move {
                if ctx.cancelled() {
                    return;
                }
                let res =
                    suggest(&q, engine, gl.as_deref(), hl.as_deref(), amazon.as_deref()).await;
                if res.is_empty() {
                    failures.fetch_add(1, Ordering::Relaxed);
                }
                for s in res {
                    let k = s.to_lowercase().trim().to_string();
                    let mut f = found.lock().unwrap_or_else(|e| e.into_inner());
                    if k.is_empty() || f.iter().any(|(x, _)| *x == k) {
                        continue;
                    }
                    if ex.iter().any(|e| e.is_match(&k)) {
                        excluded.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                    if !patterns.is_empty()
                        && seed.contains('*')
                        && !patterns.iter().any(|p| p.is_match(&k))
                    {
                        continue;
                    }
                    f.push((k, seed.clone()));
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                if d % 25 == 0 {
                    ctx.progress(d as i64, None);
                }
            }
        })
        .await;
        let (d, fl, exn) = (
            done.load(Ordering::Relaxed),
            failures.load(Ordering::Relaxed),
            excluded.load(Ordering::Relaxed),
        );
        ctx.progress(d as i64, None);
        let found = found.lock().unwrap_or_else(|e| e.into_inner()).clone();
        ctx.log(&format!(
            "{total} lookups, {fl} empty, {exn} removed by exclusions, {} unique suggestions",
            found.len()
        ));
        let items: Vec<(Option<String>, Value)> = found
            .iter()
            .map(|(k, seed)| {
                let st = if seed.contains('*') { "template" } else { "typed" };
                (Some(k.clone()), json!({ "keyword": k, "seed": seed, "seed_type": st, "word_count": crate::tools::keywords::split_ws_len(k) }))
            })
            .collect();
        reports::add_items(ctx.id, "row", &items)?;
        if util::truthy(&c["metrics"]) {
            check_autocomplete_metrics(ctx.id, &c, false).await?;
        }
        Ok(json!({ "suggestions": found.len(), "lookups": total, "failures": fl, "excluded": exn }))
    });
    Ok(id)
}

/// `{...rest}` of a report item without `_id` / `_key`.
fn rest_of(it: &Value) -> Map<String, Value> {
    let mut m = it.as_object().cloned().unwrap_or_default();
    m.shift_remove("_id");
    m.shift_remove("_key");
    m
}

pub async fn check_autocomplete_metrics(id: i64, c: &Value, amazon_volume: bool) -> Result<()> {
    let items = reports::get_items(id, Some("row"))?;
    if amazon_volume {
        let mut cost = 0.0;
        let todo: Vec<&Value> = items
            .iter()
            .filter(|i| i["amazon_volume"].is_null())
            .collect();
        for batch in todo.chunks(1000) {
            let t = json!({ "keywords": batch.iter().map(|i| i["keyword"].clone()).collect::<Vec<_>>(), "location_code": c["location_code"], "language_code": c["language_code"] });
            let (results, cst, _) = dfs::results(
                "/v3/dataforseo_labs/amazon/bulk_search_volume/live",
                t,
                &Opts::tool("autocomplete").cache(30 * 86400),
            )
            .await?;
            cost += cst;
            let mut m = Map::new();
            for r in &results {
                for it in arr(&r["items"]) {
                    m.insert(
                        str_or(&it["keyword"], "undefined"),
                        crate::js::num_or(&it["keyword_info"]["search_volume"], 0.0),
                    );
                }
            }
            for it in batch {
                let mut rest = rest_of(it);
                rest.insert(
                    "amazon_volume".into(),
                    m.get(&str_or(&it["keyword"], "undefined"))
                        .cloned()
                        .unwrap_or(Value::Null),
                );
                reports::upsert_item(id, "row", &str_or(&it["_key"], ""), &Value::Object(rest))?;
            }
        }
        reports::add_cost(id, cost);
        reports::append_log(
            id,
            &format!(
                "Amazon volume checked, cost ${}",
                crate::js::to_fixed(cost, 4)
            ),
        );
        return Ok(());
    }
    let src = match c["source"].as_str() {
        Some(s) => s.to_string(),
        None => settings::get("dfs_default_metrics_source", "labs"),
    };
    let kws: Vec<String> = items.iter().map(|i| str_or(&i["keyword"], "")).collect();
    let loc = Loc {
        location_code: c["location_code"].clone(),
        language_code: c["language_code"].clone(),
        tool: Some("autocomplete"),
        cache_sec: None,
    };
    let (map, cost) = km::fetch(&kws, &src, &loc).await?;
    for it in &items {
        let m = map.get(&str_or(&it["keyword"], ""));
        let g = |f: &str| m.map(|m| m[f].clone()).unwrap_or(Value::Null);
        let mut rest = rest_of(it);
        for f in ["volume", "cpc", "kd", "intent", "trend"] {
            rest.insert(f.into(), g(f));
        }
        reports::upsert_item(id, "row", &str_or(&it["_key"], ""), &Value::Object(rest))?;
    }
    reports::add_cost(id, cost);
    reports::append_log(
        id,
        &format!(
            "Metrics checked ({src}), cost ${}",
            crate::js::to_fixed(cost, 4)
        ),
    );
    Ok(())
}

async fn auto_route(r: Req) -> ApiResult {
    let seeds: Vec<String> = util::parse_lines(&r.b_nn("seeds", ""))
        .into_iter()
        .map(|s| crate::tools::keywords::slice16(&s, 200))
        .collect();
    if seeds.is_empty() {
        return Err(anyhow!("Add at least one seed keyword").into());
    }
    let code = r.b_num("location_code", 2840.0);
    let iso = db::text(
        "SELECT country_iso_code FROM locations WHERE location_code=? LIMIT 1",
        params![code],
    )?
    .unwrap_or_else(|| "US".into());
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert("seeds".into(), json!(seeds));
    c.insert(
        "exclude".into(),
        json!(util::parse_lines(&r.b_nn("exclude", ""))),
    );
    c.insert("country_iso".into(), json!(iso));
    c.insert("location_code".into(), db::num(code));
    c.insert("workers".into(), db::num(r.b_num("workers", 5.0)));
    ok(json!({ "id": start_autocomplete(r.ws, Value::Object(c))? }))
}

async fn auto_metrics_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let rep = reports::get(id)?.ok_or_else(|| anyhow!("Not found"))?;
    let mut c: Value = serde_json::from_str(rep["config"].as_str().unwrap_or("{}"))?;
    if !r.b("source").is_null() {
        c["source"] = r.b("source").clone();
    }
    check_autocomplete_metrics(id, &c, r.b_str("action") == Some("amazon_volume")).await?;
    ok(json!({ "ok": true }))
}

/* ---------------- People Also Ask ---------------- */

pub fn start_paa(ws: i64, c: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&c["keywords"]).iter().map(crate::js::string).collect();
    let depth = c["depth"].clone();
    let name = if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        format!(
            "{} keywords · PAA depth {}",
            keywords.len(),
            crate::js::string(&depth)
        )
    };
    let id = reports::create(ws, "paa", &name, &c, keywords.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let method = str_or(&c["method"], "dfs");
        let opts = SerpOptions {
            location_code: c["location_code"].as_i64(),
            language_code: c["language_code"].as_str().map(str::to_string),
            device: c["device"].as_str().map(str::to_string),
            depth: Some(10),
            paa_depth: c["depth"].as_i64(),
            method: Some(method.clone()),
            tool: Some("paa".into()),
            cache_sec: Some(7 * 86400),
            ..Default::default()
        };
        let questions = Arc::new(AtomicUsize::new(0));
        let done = Arc::new(AtomicUsize::new(0));
        util::p_map(keywords, if method == "dfs" { 5 } else { 1 }, |kw, _| {
            let (ctx, opts, questions, done) = (&ctx, &opts, questions.clone(), done.clone());
            async move {
                if ctx.cancelled() {
                    return;
                }
                match serp::fetch(&kw, opts).await {
                    Ok(s) => {
                        ctx.cost(s.cost);
                        let rows: Vec<(Option<String>, Value)> = s
                            .paa
                            .iter()
                            .enumerate()
                            .map(|(i, p)| {
                                let level = if i < 4 { 1 } else if i < 12 { 2 } else if i < 28 { 3 } else { 4 };
                                let q = str_or(&p["question"], "");
                                (Some(format!("{kw}::{q}")), json!({ "keyword": kw, "question": q, "level": level, "url": p["url"], "domain": p["domain"], "title": p["title"], "order": i }))
                            })
                            .collect();
                        if let Err(e) = reports::add_items(ctx.id, "row", &rows) {
                            ctx.log(&format!("{kw}: {e}"));
                        }
                        questions.fetch_add(rows.len(), Ordering::Relaxed);
                    }
                    Err(e) => ctx.log(&format!("{kw}: {e}")),
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
            }
        })
        .await;
        Ok(json!({ "questions": questions.load(Ordering::Relaxed) }))
    });
    Ok(id)
}

async fn paa_route(r: Req) -> ApiResult {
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
        db::num(r.b_num("depth", 2.0).clamp(1.0, 4.0)),
    );
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    c.insert("method".into(), or(r.b("method"), &json!("dfs")).clone());
    ok(json!({ "id": start_paa(r.ws, Value::Object(c))? }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seeds_expand() {
        assert_eq!(expand_seed("shoes", false, false), vec!["shoes"]);
        assert_eq!(expand_seed("shoes", true, false).len(), 53);
        let w = expand_seed("best * shoes", false, false);
        assert_eq!(w.len(), 37);
        assert_eq!(w[0], "best a shoes");
        assert_eq!(w[36], "best shoes");
    }
}
