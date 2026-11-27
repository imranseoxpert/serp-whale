//! Port of src/lib/tools/llm-tracker.ts (+ shared/engines.ts) and the routes llm-tracker(+[id]).

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, fixed_num, or, str_or};
use crate::routes::core::id_of;
use crate::tools::keywords::slice16;
use crate::tools::rank_tracker::update_tracker;
use crate::util::domain_of;
use crate::{ai, db, scheduler, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::get;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex};

pub fn router() -> Router {
    Router::new()
        .route("/api/llm-tracker", get(list_route).post(create_route))
        .route(
            "/api/llm-tracker/{id}",
            get(get_route)
                .post(post_route)
                .patch(patch_route)
                .delete(delete_route),
        )
}

pub fn init() {
    scheduler::register_tracker("llm_trackers", |id| Box::pin(run_scheduled(id)));
}

const UPDATABLE: &[&str] = &[
    "name",
    "brands",
    "competitors",
    "engines",
    "location_code",
    "language_code",
    "terms",
    "model_name",
    "schedule_days",
    "tags",
];

pub fn get_llm(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM llm_trackers WHERE id=?", params![id])
}

pub fn create_llm(ws: i64, t: &Value) -> Result<i64> {
    let s = |k: &str| t.get(k).map(|v| v.to_string());
    Ok(db::run(
        "INSERT INTO llm_trackers (workspace_id, name, brands, competitors, engines, location_code, language_code, terms, model_name, schedule_days, tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        params![
            ws, db::sql(&t["name"]), s("brands"), s("competitors"), s("engines"), db::sql(&t["location_code"]), db::sql(&t["language_code"]), s("terms"),
            db::sql(or(&t["model_name"], &json!("gpt-4.1-mini"))), db::sql(or(&t["schedule_days"], &json!(0))), or(&t["tags"], &json!([])).to_string()
        ],
    )?
    .1)
}

pub fn delete_llm(id: i64) -> Result<()> {
    db::run(
        "DELETE FROM llm_results WHERE snapshot_id IN (SELECT id FROM llm_snapshots WHERE tracker_id=?)",
        params![id],
    )?;
    db::run("DELETE FROM llm_snapshots WHERE tracker_id=?", params![id])?;
    db::run("DELETE FROM llm_trackers WHERE id=?", params![id])?;
    Ok(())
}

/* ---------------- engines ---------------- */

struct Answer {
    answer: String,
    citations: Vec<Value>,
    model: String,
    cost: f64,
}

fn citation(url: &str, title: &Value) -> Value {
    let mut m = Map::new();
    m.insert("url".into(), json!(url));
    m.insert("domain".into(), json!(domain_of(url)));
    if !title.is_null() {
        m.insert("title".into(), title.clone());
    }
    Value::Object(m)
}

async fn ask(engine: &str, term: &str, t: &Value) -> Result<Answer> {
    let opts = Opts::tool("llm-tracker").cache(0);
    if engine == "google_ai_overview" {
        let task = json!({ "keyword": term, "location_code": t["location_code"], "language_code": t["language_code"], "device": "desktop", "depth": 10, "load_async_ai_overview": true });
        let (result, cost, _) =
            dfs::one("/v3/serp/google/organic/live/advanced", task, &opts).await?;
        let Some(ao) = arr(&result["items"])
            .iter()
            .find(|i| i["type"] == "ai_overview")
        else {
            return Ok(Answer {
                answer: String::new(),
                citations: vec![],
                model: "google_ai_overview".into(),
                cost,
            });
        };
        let mut refs = Vec::new();
        let mut collect = |a: &Value| {
            for r in arr(a) {
                if util::truthy(&r["url"]) {
                    refs.push(citation(&crate::js::string(&r["url"]), &r["title"]));
                }
            }
        };
        collect(&ao["references"]);
        for sub in arr(&ao["items"]) {
            collect(&sub["references"]);
        }
        let joined = arr(&ao["items"])
            .iter()
            .map(|i| str_or(&i["text"], ""))
            .collect::<Vec<_>>()
            .join("\n");
        let answer = if !ao["markdown"].is_null() {
            crate::js::string(&ao["markdown"])
        } else if !ao["text"].is_null() {
            crate::js::string(&ao["text"])
        } else {
            joined
        };
        return Ok(Answer {
            answer,
            citations: refs,
            model: "google_ai_overview".into(),
            cost,
        });
    }
    if engine == "google_ai_mode" {
        let (result, cost, _) = dfs::one("/v3/serp/google/ai_mode/live/advanced", json!({ "keyword": term, "location_code": t["location_code"], "language_code": t["language_code"] }), &opts).await?;
        let (mut refs, mut text) = (Vec::new(), String::new());
        for it in arr(&result["items"]) {
            text.push_str(&format!(
                "{}\n",
                str_or(or(&it["markdown"], &it["text"]), "")
            ));
            for r in arr(&it["references"])
                .iter()
                .filter(|r| util::truthy(&r["url"]))
            {
                refs.push(citation(&crate::js::string(&r["url"]), &r["title"]));
            }
            for sub in arr(&it["items"]) {
                text.push_str(&format!(
                    "{}\n",
                    str_or(or(&sub["markdown"], &sub["text"]), "")
                ));
                for r in arr(&sub["references"])
                    .iter()
                    .filter(|r| util::truthy(&r["url"]))
                {
                    refs.push(citation(&crate::js::string(&r["url"]), &r["title"]));
                }
            }
        }
        return Ok(Answer {
            answer: text.trim().to_string(),
            citations: refs,
            model: "google_ai_mode".into(),
            cost,
        });
    }
    let platform = if engine == "chatgpt" || engine == "chatgpt_web" {
        "chat_gpt"
    } else {
        engine
    };
    let default_model = match platform {
        "chat_gpt" => {
            if util::truthy(&t["model_name"]) {
                crate::js::string(&t["model_name"])
            } else {
                "gpt-4.1-mini".into()
            }
        }
        "gemini" => "gemini-2.5-flash".into(),
        "perplexity" => "sonar".into(),
        "claude" => "claude-sonnet-4-5".into(),
        _ => String::new(),
    };
    let mut task = json!({ "user_prompt": slice16(term, 500), "max_output_tokens": 1024 });
    if !default_model.is_empty() {
        let m = task.as_object_mut().expect("object");
        let mut ordered = Map::new();
        ordered.insert("user_prompt".into(), m["user_prompt"].clone());
        ordered.insert("model_name".into(), json!(default_model));
        ordered.insert("max_output_tokens".into(), json!(1024));
        task = Value::Object(ordered);
    }
    if engine == "chatgpt_web" {
        task["web_search"] = json!(true);
        task["force_web_search"] = json!(true);
    }
    if engine == "perplexity" {
        task["web_search"] = json!(true);
    }
    let (result, cost, _) = dfs::one(
        &format!("/v3/ai_optimization/{platform}/llm_responses/live"),
        task,
        &opts,
    )
    .await?;
    let items = arr(&result["items"]);
    let mut answer = String::new();
    let mut refs: Vec<Value> = Vec::new();
    let clean = |u: &str| -> String {
        let u = if let Some(s) = u
            .strip_suffix("?utm_source=openai")
            .or_else(|| u.strip_suffix("&utm_source=openai"))
        {
            s.to_string()
        } else {
            u.to_string()
        };
        u.replacen("?utm_source=openai&", "?", 1)
    };
    let mut add_ref = |url: &Value, title: &Value| {
        if !util::truthy(url) {
            return;
        }
        let u = clean(&crate::js::string(url));
        if !refs.iter().any(|r| r["url"] == u.as_str()) {
            refs.push(citation(&u, title));
        }
    };
    for it in items.iter().filter(|it| it["type"] == "message") {
        for s in arr(&it["sections"]) {
            answer.push_str(&format!("{}\n", str_or(&s["text"], "")));
            for a in arr(&s["annotations"]) {
                add_ref(&a["url"], &a["title"]);
            }
        }
    }
    let mut srs: Vec<Value> = arr(&result["search_results"]).to_vec();
    for it in items {
        srs.extend(arr(&it["search_results"]).iter().cloned());
    }
    for sr in &srs {
        add_ref(&sr["url"], &sr["title"]);
    }
    let model = if result["model_name"].is_null() {
        default_model
    } else {
        crate::js::string(&result["model_name"])
    };
    Ok(Answer {
        answer: answer.trim().to_string(),
        citations: refs,
        model,
        cost,
    })
}

/* ---------------- extraction ---------------- */

/// Brand mentions in order of first appearance, positions renumbered 1..n.
pub fn find_mentions(answer: &str, brands: &[(String, Vec<String>)]) -> Vec<Value> {
    let utf16_at = |byte: usize| answer[..byte].encode_utf16().count();
    let units: Vec<u16> = answer.encode_utf16().collect();
    let mut out: Vec<(usize, Value)> = Vec::new();
    for (name, variants) in brands {
        let (mut first, mut count, mut snippet) = (usize::MAX, 0, String::new());
        for v in std::iter::once(name)
            .chain(variants.iter())
            .filter(|v| !v.is_empty())
        {
            let Ok(re) = fancy_regex::Regex::new(&format!(
                "(?i)(?<![A-Za-z0-9_]){}(?![A-Za-z0-9_])",
                fancy_regex::escape(v)
            )) else {
                continue;
            };
            for m in re.find_iter(answer).flatten() {
                count += 1;
                let idx = utf16_at(m.start());
                if idx < first {
                    first = idx;
                    let vl = v.encode_utf16().count();
                    let (a, b) = (idx.saturating_sub(120), (idx + vl + 120).min(units.len()));
                    snippet = crate::scrape::squash_keep(&String::from_utf16_lossy(&units[a..b]));
                }
            }
        }
        if count > 0 {
            out.push((
                first,
                json!({ "brand": name, "position": first, "count": count, "snippet": snippet }),
            ));
        }
    }
    out.sort_by_key(|x| x.0);
    out.into_iter()
        .enumerate()
        .map(|(i, (_, mut m))| {
            m["position"] = json!(i + 1);
            m
        })
        .collect()
}

async fn discover_brands(answer: &str, known: &[String]) -> Vec<String> {
    if !ai::configured() || answer.is_empty() {
        return vec![];
    }
    let prompt = format!(
        "List the brand, company or product names mentioned in this AI answer. Return JSON {{\"brands\":[\"...\"]}} with distinct names, no generic words.\n\n{}",
        slice16(answer, 6000)
    );
    let res = async {
        ai::parse_json_loose(
            &ai::complete(ai::Ask {
                prompt: &prompt,
                json: true,
                max_tokens: Some(500),
                temperature: Some(0.0),
                ..Default::default()
            })
            .await?,
        )
    }
    .await;
    match res {
        Ok(j) => arr(&j["brands"])
            .iter()
            .map(|b| crate::js::string(b).trim().to_string())
            .filter(|b| {
                !b.is_empty() && !known.iter().any(|k| k.to_lowercase() == b.to_lowercase())
            })
            .collect(),
        Err(_) => vec![],
    }
}

async fn sentiment_of(text: &str, lang: &str) -> Value {
    let key = settings::get_or_empty("google_nlp_key");
    if key.is_empty() || text.is_empty() {
        return Value::Null;
    }
    let body = json!({ "document": { "type": "PLAIN_TEXT", "content": text, "language": lang.split('-').next().unwrap_or("") }, "encodingType": "UTF8" });
    let res = async {
        let r = dfs::http()
            .post(format!(
                "https://language.googleapis.com/v1/documents:analyzeSentiment?key={key}"
            ))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await?;
        Ok::<Value, anyhow::Error>(r.json().await?)
    }
    .await;
    match res {
        Ok(j) if j["documentSentiment"]["score"].is_number() => {
            j["documentSentiment"]["score"].clone()
        }
        _ => Value::Null,
    }
}

fn brand_list(t: &Value) -> Vec<(String, Vec<String>)> {
    arr(&db::j(&t["brands"], json!([])))
        .iter()
        .map(|b| {
            (
                str_or(&b["name"], "undefined"),
                arr(&b["variants"]).iter().map(crate::js::string).collect(),
            )
        })
        .collect()
}

pub async fn run_llm(id: i64) -> Result<i64> {
    let t = get_llm(id)?.ok_or_else(|| anyhow!("Tracker not found"))?;
    if db::get(
        "SELECT id FROM llm_snapshots WHERE tracker_id=? AND status='running'",
        params![id],
    )?
    .is_some()
    {
        bail!("A run is already in progress");
    }
    let terms: Vec<String> = arr(&db::j(&t["terms"], json!([])))
        .iter()
        .map(|x| str_or(&x["term"], "undefined"))
        .collect();
    let engines: Vec<String> = arr(&db::j(&t["engines"], json!([])))
        .iter()
        .map(crate::js::string)
        .collect();
    let jobs: Vec<(String, String)> = terms
        .iter()
        .flat_map(|term| engines.iter().map(move |e| (term.clone(), e.clone())))
        .collect();
    if jobs.is_empty() {
        bail!("No search terms or engines");
    }
    let (_, sid) = db::run(
        "INSERT INTO llm_snapshots (tracker_id, status, total) VALUES (?,?,?)",
        params![id, "running", jobs.len() as i64],
    )?;
    db::log(
        "llm_tracker",
        id,
        &format!(
            "Run started: {} terms × {} engines",
            terms.len(),
            engines.len()
        ),
        "info",
    );
    tokio::spawn(async move {
        let brands = brand_list(&t);
        let mut comp: Vec<String> = Vec::new();
        for c in arr(&db::j(&t["competitors"], json!([])))
            .iter()
            .map(crate::js::string)
        {
            if !comp.contains(&c) {
                comp.push(c);
            }
        }
        let competitors = Arc::new(Mutex::new(comp));
        let lang = str_or(&t["language_code"], "");
        util::p_map(jobs, 4, |(term, engine), _| {
            let (t, brands, competitors, lang) = (&t, &brands, competitors.clone(), &lang);
            async move {
                let res: Result<()> = async {
                    let r = ask(&engine, &term, t).await?;
                    let known: Vec<String> = brands.iter().map(|b| b.0.clone()).chain(competitors.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned()).collect();
                    let discovered = discover_brands(&r.answer, &known).await;
                    let all: Vec<(String, Vec<String>)> = {
                        let mut c = competitors.lock().unwrap_or_else(|e| e.into_inner());
                        for d in discovered {
                            if !c.contains(&d) {
                                c.push(d);
                            }
                        }
                        brands.iter().cloned().chain(c.iter().map(|n| (n.clone(), vec![]))).collect()
                    };
                    let mut mentions = find_mentions(&r.answer, &all);
                    for m in mentions.iter_mut() {
                        if brands.iter().any(|b| m["brand"] == b.0.as_str()) {
                            m["sentiment"] = sentiment_of(&str_or(&m["snippet"], ""), lang).await;
                        }
                    }
                    let scored: Vec<f64> = mentions.iter().filter(|m| brands.iter().any(|b| m["brand"] == b.0.as_str())).filter(|m| !m["sentiment"].is_null()).map(|m| crate::js::number(&m["sentiment"])).collect();
                    let sentiment = if scored.is_empty() { None } else { Some(scored.iter().sum::<f64>() / scored.len() as f64) };
                    db::run(
                        "INSERT INTO llm_results (snapshot_id, term, engine, answer, mentions, citations, sentiment, model) VALUES (?,?,?,?,?,?,?,?)",
                        params![sid, term, engine, r.answer, Value::Array(mentions).to_string(), Value::Array(r.citations).to_string(), sentiment, r.model],
                    )?;
                    db::run("UPDATE llm_snapshots SET done=done+1, cost=cost+? WHERE id=?", params![r.cost, sid])?;
                    Ok(())
                }
                .await;
                if let Err(e) = res {
                    let _ = db::run("INSERT INTO llm_results (snapshot_id, term, engine, error) VALUES (?,?,?,?)", params![sid, term, engine, e.to_string()]);
                    let _ = db::run("UPDATE llm_snapshots SET done=done+1 WHERE id=?", params![sid]);
                    db::log("llm_tracker", id, &format!("{engine} · {term}: {e}"), "error");
                }
            }
        })
        .await;
        let comp = competitors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let _ = update_tracker(
            "llm_trackers",
            UPDATABLE,
            id,
            &json!({ "competitors": comp }),
            true,
        );
        let _ = db::run(
            "UPDATE llm_snapshots SET status='done' WHERE id=?",
            params![sid],
        );
        let _ = db::run(
            "UPDATE llm_trackers SET last_run_at=? WHERE id=?",
            params![db::now_iso(), id],
        );
        db::log(
            "llm_tracker",
            id,
            &format!("Snapshot #{sid} finished"),
            "info",
        );
        crate::tools::automations::fire_trigger(
            "llm_tracker_done",
            id,
            json!({ "snapshotId": sid }),
        )
        .await;
    });
    Ok(sid)
}

pub async fn run_scheduled(id: i64) -> Result<()> {
    if let Err(e) = run_llm(id).await {
        db::log(
            "llm_tracker",
            id,
            &format!("Scheduled run skipped: {e}"),
            "warn",
        );
    }
    Ok(())
}

/// Re-apply brand matching to stored answers.
pub fn rematch(id: i64) -> Result<usize> {
    let t = get_llm(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'brands')"))?;
    let all: Vec<(String, Vec<String>)> = brand_list(&t)
        .into_iter()
        .chain(
            arr(&db::j(&t["competitors"], json!([])))
                .iter()
                .map(|c| (crate::js::string(c), vec![])),
        )
        .collect();
    let rows = db::all(
        "SELECT r.id, r.answer FROM llm_results r JOIN llm_snapshots s ON s.id=r.snapshot_id WHERE s.tracker_id=? AND r.answer IS NOT NULL",
        params![id],
    )?;
    for r in &rows {
        db::run(
            "UPDATE llm_results SET mentions=? WHERE id=?",
            params![
                Value::Array(find_mentions(&str_or(&r["answer"], ""), &all)).to_string(),
                r["id"].as_i64()
            ],
        )?;
    }
    Ok(rows.len())
}

/* ---------------- analysis ---------------- */

fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn push_unique(v: &mut Vec<Value>, x: &Value) {
    if !v.contains(x) {
        v.push(x.clone());
    }
}

pub fn llm_overview(id: i64) -> Result<Value> {
    let t = get_llm(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'brands')"))?;
    let brands = db::j(&t["brands"], json!([]));
    let blist = arr(&brands).to_vec();
    let main = blist
        .iter()
        .find(|b| util::truthy(&b["main"]))
        .map(|b| b["name"].clone())
        .or_else(|| blist.first().map(|b| b["name"].clone()))
        .filter(|v| !v.is_null())
        .unwrap_or(json!(""));
    let my_names: Vec<Value> = blist.iter().map(|b| b["name"].clone()).collect();
    let snaps = db::all(
        "SELECT * FROM llm_snapshots WHERE tracker_id=? ORDER BY created_at",
        params![id],
    )?;
    let terms = db::j(&t["terms"], json!([]));
    let engines = db::j(&t["engines"], json!([]));
    let n_terms = arr(&terms).len().max(1) as f64;
    let results_of = |sid: i64| {
        db::all(
            "SELECT * FROM llm_results WHERE snapshot_id=?",
            params![sid],
        )
    };
    let brand_stats = |rs: &[Value]| -> Vec<Value> {
        struct S {
            brand: Value,
            mentions: f64,
            pos_sum: f64,
            top3: f64,
            queries: Vec<Value>,
            sent_sum: f64,
            sent_n: f64,
            citations: f64,
        }
        let mut m: Vec<S> = Vec::new();
        for r in rs {
            let cits = db::j(&r["citations"], json!([]));
            for x in arr(&db::j(&r["mentions"], json!([]))) {
                let ix = match m.iter().position(|s| s.brand == x["brand"]) {
                    Some(i) => i,
                    None => {
                        m.push(S {
                            brand: x["brand"].clone(),
                            mentions: 0.0,
                            pos_sum: 0.0,
                            top3: 0.0,
                            queries: vec![],
                            sent_sum: 0.0,
                            sent_n: 0.0,
                            citations: 0.0,
                        });
                        m.len() - 1
                    }
                };
                let b = &mut m[ix];
                b.mentions += 1.0;
                let p = crate::js::number(&x["position"]);
                b.pos_sum += p;
                if p <= 3.0 {
                    b.top3 += 1.0;
                }
                push_unique(&mut b.queries, &r["term"]);
                if !x["sentiment"].is_null() {
                    b.sent_sum += crate::js::number(&x["sentiment"]);
                    b.sent_n += 1.0;
                }
                if let Some(site) = blist
                    .iter()
                    .find(|bb| bb["name"] == x["brand"])
                    .and_then(|bb| bb["website"].as_str().filter(|s| !s.is_empty()))
                {
                    let d = domain_of(site);
                    b.citations += arr(&cits)
                        .iter()
                        .filter(|c| {
                            c["domain"] == d.as_str()
                                || str_or(&c["domain"], "").ends_with(&format!(".{d}"))
                        })
                        .count() as f64;
                }
            }
        }
        let total = {
            let n = rs.iter().filter(|r| !r["answer"].is_null()).count() as f64;
            if n == 0.0 { 1.0 } else { n }
        };
        let mut out: Vec<(f64, Value)> = m
            .into_iter()
            .map(|b| {
                let vis: f64 = crate::js::to_fixed(b.mentions / total * 100.0, 1).parse().unwrap_or(0.0);
                let sentiment = if b.sent_n > 0.0 { json!(js_round((b.sent_sum / b.sent_n + 1.0) * 50.0)) } else { Value::Null };
                let v = json!({
                    "brand": b.brand, "is_me": my_names.contains(&b.brand), "visibility": db::num(vis), "top3_visibility": fixed_num(b.top3 / total * 100.0, 1),
                    "avg_position": fixed_num(b.pos_sum / b.mentions, 2), "mentions": db::num(b.mentions), "detection_rate": fixed_num(b.queries.len() as f64 / n_terms * 100.0, 1),
                    "sentiment": sentiment, "citations": db::num(b.citations),
                });
                (vis, v)
            })
            .collect();
        out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        out.into_iter().map(|x| x.1).collect()
    };
    let done: Vec<&Value> = snaps.iter().filter(|s| s["status"] == "done").collect();
    let mut series = Vec::new();
    for s in &done {
        let st = brand_stats(&results_of(s["id"].as_i64().unwrap_or(0))?);
        let mut by = Map::new();
        for b in st {
            by.insert(crate::js::string(&b["brand"]), b);
        }
        let date: String = str_or(&s["created_at"], "").chars().take(10).collect();
        series.push(json!({ "date": date, "snapshot_id": s["id"], "brands": by }));
    }
    let last_rs = match done.last() {
        Some(l) => results_of(l["id"].as_i64().unwrap_or(0))?,
        None => vec![],
    };
    let stats = brand_stats(&last_rs);
    let me = stats.iter().find(|s| s["brand"] == main).cloned();
    let term_rows: Vec<Value> = arr(&terms)
        .iter()
        .map(|tt| {
            let rs: Vec<&Value> = last_rs.iter().filter(|r| r["term"] == tt["term"]).collect();
            let mut per_engine = Map::new();
            let (mut pos_sum, mut pos_n, mut vis, mut cits) = (0.0, 0.0, 0.0, 0usize);
            for r in &rs {
                let ms = db::j(&r["mentions"], json!([]));
                let mut mine: Vec<&Value> = arr(&ms)
                    .iter()
                    .filter(|m| my_names.contains(&m["brand"]))
                    .collect();
                mine.sort_by(|a, b| {
                    crate::js::number(&a["position"])
                        .partial_cmp(&crate::js::number(&b["position"]))
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                let v = match mine.first() {
                    Some(m) => m["position"].clone(),
                    None if !r["answer"].is_null() => json!(0),
                    None => Value::Null,
                };
                per_engine.insert(crate::js::string(&r["engine"]), v);
                if let Some(m) = mine.first() {
                    pos_sum += crate::js::number(&m["position"]);
                    pos_n += 1.0;
                    vis += 1.0;
                }
                cits += arr(&db::j(&r["citations"], json!([]))).len();
            }
            let sent: Vec<f64> = rs
                .iter()
                .filter(|r| !r["sentiment"].is_null())
                .map(|r| crate::js::number(&r["sentiment"]))
                .collect();
            let mut row = tt.clone();
            row["avg_position"] = if pos_n > 0.0 {
                fixed_num(pos_sum / pos_n, 2)
            } else {
                Value::Null
            };
            row["visibility"] = if rs.is_empty() {
                Value::Null
            } else {
                fixed_num(vis / rs.len() as f64 * 100.0, 0)
            };
            row["citations"] = json!(cits);
            row["perEngine"] = Value::Object(per_engine);
            row["sentiment"] = if sent.is_empty() {
                Value::Null
            } else {
                json!(js_round(
                    (sent.iter().sum::<f64>() / sent.len() as f64 + 1.0) * 50.0
                ))
            };
            row
        })
        .collect();
    let mut cit: Vec<(
        String,
        Map<String, Value>,
        f64,
        Vec<Value>,
        Vec<Value>,
        Vec<Value>,
    )> = Vec::new();
    for r in &last_rs {
        let ms = db::j(&r["mentions"], json!([]));
        for c in arr(&db::j(&r["citations"], json!([]))) {
            let url = str_or(&c["url"], "");
            let ix = match cit.iter().position(|x| x.0 == url) {
                Some(i) => i,
                None => {
                    cit.push((
                        url.clone(),
                        c.as_object().cloned().unwrap_or_default(),
                        0.0,
                        vec![],
                        vec![],
                        vec![],
                    ));
                    cit.len() - 1
                }
            };
            let x = &mut cit[ix];
            x.2 += 1.0;
            push_unique(&mut x.3, &r["term"]);
            push_unique(&mut x.4, &r["engine"]);
            for m in arr(&ms) {
                push_unique(&mut x.5, &m["brand"]);
            }
        }
    }
    let mut citations: Vec<(f64, Value)> = cit
        .into_iter()
        .map(|(_, mut c, n, terms, engines, brands)| {
            c.insert("count".into(), db::num(n));
            c.insert("terms".into(), json!(terms));
            c.insert("engines".into(), json!(engines));
            c.insert("brands".into(), json!(brands));
            (n, Value::Object(c))
        })
        .collect();
    citations.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut domains: Vec<(String, f64)> = Vec::new();
    for (n, c) in &citations {
        let d = str_or(&c["domain"], "undefined");
        match domains.iter_mut().find(|x| x.0 == d) {
            Some(x) => x.1 += n,
            None => domains.push((d, *n)),
        }
    }
    domains.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut tracker = t.clone();
    tracker["brands"] = brands;
    tracker["competitors"] = db::j(&t["competitors"], json!([]));
    tracker["engines"] = engines;
    tracker["terms"] = terms;
    tracker["tags"] = db::j(&t["tags"], json!([]));
    let responses: Vec<Value> = last_rs
        .into_iter()
        .map(|mut r| {
            r["mentions"] = db::j(&r["mentions"], json!([]));
            r["citations"] = db::j(&r["citations"], json!([]));
            r
        })
        .collect();
    let mut out = Map::new();
    out.insert("tracker".into(), tracker);
    out.insert("main".into(), main);
    out.insert("snapshots".into(), json!(snaps));
    out.insert("series".into(), json!(series));
    out.insert("stats".into(), json!(stats));
    crate::js::put(&mut out, "me", me);
    out.insert("termRows".into(), json!(term_rows));
    out.insert(
        "citations".into(),
        json!(citations.into_iter().map(|c| c.1).collect::<Vec<_>>()),
    );
    out.insert(
        "domains".into(),
        json!(
            domains
                .into_iter()
                .map(|(domain, count)| json!({ "domain": domain, "count": db::num(count) }))
                .collect::<Vec<_>>()
        ),
    );
    out.insert("responses".into(), json!(responses));
    out.insert("running".into(), db::get("SELECT * FROM llm_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1", params![id])?.unwrap_or(Value::Null));
    out.insert("logs".into(), json!(db::all("SELECT * FROM run_logs WHERE owner_type='llm_tracker' AND owner_id=? ORDER BY id DESC LIMIT 50", params![id])?));
    Ok(Value::Object(out))
}

/* ---------------- routes ---------------- */

async fn list_route(r: Req) -> ApiResult {
    let rows: Vec<Value> = db::all(
        "SELECT t.*, (SELECT COUNT(*) FROM llm_snapshots s WHERE s.tracker_id=t.id AND status='done') runs, (SELECT status FROM llm_snapshots s WHERE s.tracker_id=t.id ORDER BY id DESC LIMIT 1) last_status FROM llm_trackers t WHERE workspace_id=? ORDER BY created_at DESC",
        params![r.ws],
    )?
    .into_iter()
    .map(|mut t| {
        for k in ["brands", "engines", "terms", "tags", "competitors"] {
            t[k] = db::j(&t[k], json!([]));
        }
        t
    })
    .collect();
    ok(json!(rows))
}

async fn create_route(r: Req) -> ApiResult {
    if arr(r.b("brands")).is_empty()
        || arr(r.b("terms")).is_empty()
        || arr(r.b("engines")).is_empty()
    {
        return Err(anyhow!("Brand, search terms and at least one engine are required").into());
    }
    let mut spec = r.body.clone();
    spec["location_code"] = db::num(r.b_num("location_code", 2840.0));
    spec["language_code"] = json!(r.b_or("language_code", "en"));
    ok(json!({ "id": create_llm(r.ws, &spec)? }))
}

async fn get_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    ok(llm_overview(id_of(&id))?)
}

async fn post_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    if r.b_str("action") == Some("rematch") {
        return ok(json!({ "updated": rematch(id)? }));
    }
    ok(json!({ "snapshot": run_llm(id).await? }))
}

async fn patch_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    update_tracker("llm_trackers", UPDATABLE, id, &r.body, true)?;
    if r.body.get("brands").is_some() || r.body.get("competitors").is_some() {
        rematch(id)?;
    }
    ok(json!({ "ok": true }))
}

async fn delete_route(Path(id): Path<String>, _r: Req) -> ApiResult {
    delete_llm(id_of(&id))?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mentions() {
        let a = "We like Acme and ACME Pro. Globex is fine; acmes is not Acme_x.";
        let m = find_mentions(
            a,
            &[
                ("Globex".into(), vec![]),
                ("Acme".into(), vec!["Acme Pro".into()]),
            ],
        );
        assert_eq!(m[0]["brand"], "Acme");
        assert_eq!(m[0]["position"], 1);
        assert_eq!(m[0]["count"], 3);
        assert_eq!(m[1]["brand"], "Globex");
    }
}
