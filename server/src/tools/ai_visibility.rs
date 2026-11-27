//! Port of src/lib/tools/ai-visibility.ts and the routes ai-visibility(+[id]) and fan-out.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, fixed_num, or, str_or, to_fixed};
use crate::routes::core::id_of;
use crate::tools::keywords::slice16;
use crate::util::{clean_domain, domain_of};
use crate::{db, reports, util};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::extract::Path;
use axum::routing::{get, post};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;
use std::time::Duration;

pub fn router() -> Router {
    Router::new()
        .route("/api/ai-visibility", post(start_route))
        .route("/api/ai-visibility/{id}", get(get_route))
        .route("/api/fan-out", post(fan_out))
}

fn mentions(text: &str, names: &[String]) -> bool {
    names.iter().filter(|n| !n.is_empty()).any(|n| {
        fancy_regex::Regex::new(&format!(
            "(?i)(?<![A-Za-z0-9_]){}(?![A-Za-z0-9_])",
            fancy_regex::escape(n)
        ))
        .ok()
        .and_then(|re| re.is_match(text).ok())
        .unwrap_or(false)
    })
}

fn cutoff(days: f64) -> Option<String> {
    (days > 0.0).then(|| {
        format!(
            "{} +00:00",
            (chrono::Utc::now() - chrono::Duration::milliseconds((days * 86400000.0) as i64))
                .format("%Y-%m-%d %H:%M:%S")
        )
    })
}

fn limit_of(c: &Value) -> Value {
    let l = if c["limit"].is_null() {
        200.0
    } else {
        crate::js::number(&c["limit"])
    };
    db::num(l.clamp(10.0, 1000.0))
}

async fn search_answers(platform: &str, c: &Value, keyword: &str) -> Result<(Vec<Value>, f64)> {
    let mut task = json!({
        "target": [{ "keyword": keyword, "search_scope": ["answer"], "match_type": "word_match" }], "platform": platform, "language_code": c["language_code"],
        "limit": limit_of(c), "order_by": ["ai_search_volume,desc"],
    });
    if util::truthy(&c["location_code"]) {
        task["location_code"] = c["location_code"].clone();
    }
    let mut filters: Vec<Value> = Vec::new();
    if let Some(cut) = cutoff(crate::js::number(&c["window_days"])) {
        filters.push(json!(["last_response_at", ">=", cut]));
    }
    if util::truthy(&c["topic"]) {
        if !filters.is_empty() {
            filters.push(json!("and"));
        }
        filters.push(json!([
            "question",
            "like",
            format!("%{}%", crate::js::string(&c["topic"]))
        ]));
    }
    if !filters.is_empty() {
        task["filters"] = json!(filters);
    }
    let (results, cost, _) = dfs::results(
        "/v3/ai_optimization/llm_mentions/search/live",
        task,
        &Opts::tool("ai-visibility").cache(7 * 86400),
    )
    .await?;
    let mut items = Vec::new();
    for r in &results {
        for it in arr(&r["items"]) {
            let sources: Vec<Value> = arr(&it["sources"])
                .iter()
                .filter(|s| util::truthy(&s["url"]))
                .map(|s| {
                    let u = crate::js::string(&s["url"]);
                    let mut m = Map::new();
                    m.insert("url".into(), json!(u));
                    m.insert(
                        "domain".into(),
                        json!(if s["domain"].is_null() {
                            domain_of(&u)
                        } else {
                            crate::js::string(&s["domain"])
                        }),
                    );
                    if !s["title"].is_null() {
                        m.insert("title".into(), s["title"].clone());
                    }
                    Value::Object(m)
                })
                .collect();
            items.push(json!({
                "platform": str_or(or(&it["platform"], &json!(platform)), ""), "question": str_or(&it["question"], ""), "answer": str_or(&it["answer"], ""),
                "brands_named": [], "sources": sources, "ai_search_volume": it["ai_search_volume"], "monthly": or(&it["monthly_searches"], &json!([])),
                "first": it["first_response_at"], "last": it["last_response_at"], "fanout": or(&it["fan_out_queries"], &json!([])),
                "brand_entities": arr(&it["brand_entities"]).iter().map(|b| crate::js::str_or(&b["title"], "undefined")).collect::<Vec<_>>(),
            }));
        }
    }
    Ok((items, cost))
}

/// (name, variants) for the brand and each competitor.
fn all_brands(c: &Value) -> Vec<(String, Vec<String>)> {
    let mut v = vec![(
        str_or(&c["brand"]["name"], "undefined"),
        arr(&c["brand"]["variants"])
            .iter()
            .map(crate::js::string)
            .collect(),
    )];
    v.extend(
        arr(&c["competitors"])
            .iter()
            .map(|n| (crate::js::string(n), vec![])),
    );
    v
}

pub fn start_ai_visibility(ws: i64, c: Value) -> Result<i64> {
    let platforms: Vec<String> = arr(&c["platforms"]).iter().map(crate::js::string).collect();
    let n_comp = arr(&c["competitors"]).len();
    let name = if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        format!(
            "{} · AI visibility",
            str_or(&c["brand"]["name"], "undefined")
        )
    };
    let id = reports::create(
        ws,
        "ai-visibility",
        &name,
        &c,
        (platforms.len() * (1 + n_comp)) as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let brands = all_brands(&c);
        let mut seen: Vec<(String, Value)> = Vec::new();
        let mut done = 0;
        let exclude = util::truthy(&c["exclude_branded"]);
        for platform in &platforms {
            for (bname, variants) in &brands {
                if ctx.cancelled() {
                    break;
                }
                let names: Vec<String> = std::iter::once(bname.clone())
                    .chain(variants.iter().cloned())
                    .filter(|n| !n.is_empty())
                    .collect();
                for n in names.iter().take(2) {
                    let (items, cost) = search_answers(platform, &c, n).await?;
                    ctx.cost(cost);
                    for it in &items {
                        let q = str_or(&it["question"], "").to_lowercase();
                        if exclude
                            && brands.iter().any(|(bn, bv)| {
                                std::iter::once(bn)
                                    .chain(bv.iter())
                                    .any(|v| !v.is_empty() && q.contains(&v.to_lowercase()))
                            })
                        {
                            continue;
                        }
                        let key = format!(
                            "{}::{}",
                            str_or(&it["platform"], ""),
                            str_or(&it["question"], "")
                        );
                        let answer = str_or(&it["answer"], "");
                        let named: Vec<&String> = brands
                            .iter()
                            .filter(|(bn, bv)| {
                                mentions(
                                    &answer,
                                    &std::iter::once(bn.clone())
                                        .chain(bv.iter().cloned())
                                        .collect::<Vec<_>>(),
                                )
                            })
                            .map(|b| &b.0)
                            .collect();
                        match seen.iter_mut().find(|s| s.0 == key) {
                            Some(s) => s.1["brands_named"] = json!(named),
                            None => {
                                let mut x = it.clone();
                                x["brands_named"] = json!(named);
                                seen.push((key, x));
                            }
                        }
                    }
                    ctx.log(&format!(
                        "{platform} · \"{n}\": {} answers (${})",
                        items.len(),
                        to_fixed(cost, 3)
                    ));
                }
                done += 1;
                ctx.progress(done, None);
            }
        }
        let items: Vec<(Option<String>, Value)> =
            seen.into_iter().map(|(k, v)| (Some(k), v)).collect();
        reports::add_items(id, "answer", &items)?;
        if util::truthy(&c["brand"]["website"]) {
            let site = clean_domain(&crate::js::string(&c["brand"]["website"]));
            for platform in &platforms {
                let res: Result<()> = async {
                    let mut task = json!({
                        "target": [{ "domain": site, "search_scope": ["sources"], "include_subdomains": true }], "platform": platform, "language_code": c["language_code"],
                        "limit": limit_of(&c), "order_by": ["ai_search_volume,desc"],
                    });
                    if util::truthy(&c["location_code"]) {
                        task["location_code"] = c["location_code"].clone();
                    }
                    if let Some(cut) = cutoff(crate::js::number(&c["window_days"])) {
                        task["filters"] = json!([["last_response_at", ">=", cut]]);
                    }
                    let (results, cost, _) = dfs::results("/v3/ai_optimization/llm_mentions/search/live", task, &Opts::tool("ai-visibility").cache(7 * 86400)).await?;
                    ctx.cost(cost);
                    let mut pages: Vec<(String, f64, f64, Vec<Value>)> = Vec::new();
                    for r in &results {
                        for it in arr(&r["items"]) {
                            for s in arr(&it["sources"]) {
                                let d = if s["domain"].is_null() { domain_of(&str_or(&s["url"], "")) } else { crate::js::string(&s["domain"]) };
                                if d == site || d.ends_with(&format!(".{site}")) {
                                    let u = str_or(&s["url"], "undefined");
                                    let ix = match pages.iter().position(|p| p.0 == u) {
                                        Some(i) => i,
                                        None => {
                                            pages.push((u.clone(), 0.0, 0.0, vec![]));
                                            pages.len() - 1
                                        }
                                    };
                                    let p = &mut pages[ix];
                                    p.1 += 1.0;
                                    p.2 += crate::js::number(or(&it["ai_search_volume"], &json!(0)));
                                    if p.3.len() < 20 {
                                        p.3.push(json!(str_or(&it["question"], "undefined")));
                                    }
                                }
                            }
                        }
                    }
                    let rows: Vec<(Option<String>, Value)> = pages
                        .into_iter()
                        .map(|(u, n, vol, qs)| (Some(format!("{platform}::{u}")), json!({ "url": u, "count": db::num(n), "volume": db::num(vol), "questions": qs, "platform": platform })))
                        .collect();
                    reports::add_items(id, "cited_page", &rows)?;
                    Ok(())
                }
                .await;
                if let Err(e) = res {
                    ctx.log(&format!("citations {platform}: {e}"));
                }
            }
        }
        let demand: Result<()> = async {
            let kws: Vec<String> = brands.iter().take(20).map(|b| b.0.to_lowercase()).collect();
            let task = json!({ "keywords": kws, "location_code": or(&c["location_code"], &json!(2840)), "language_code": c["language_code"] });
            let (result, cost, _) = dfs::one("/v3/ai_optimization/ai_keyword_data/keywords_search_volume/live", task, &Opts::tool("ai-visibility").cache(7 * 86400)).await?;
            ctx.cost(cost);
            let rows: Vec<(Option<String>, Value)> = arr(&result["items"])
                .iter()
                .map(|it| {
                    let mut m = Map::new();
                    crate::js::put(&mut m, "keyword", it.get("keyword").cloned());
                    crate::js::put(&mut m, "ai_search_volume", it.get("ai_search_volume").cloned());
                    crate::js::put(&mut m, "monthly", it.get("ai_monthly_searches").cloned());
                    (Some(str_or(&it["keyword"], "undefined")), Value::Object(m))
                })
                .collect();
            reports::add_items(id, "demand", &rows)?;
            Ok(())
        }
        .await;
        if let Err(e) = demand {
            ctx.log(&format!("AI demand: {e}"));
        }
        summarize(id)
    });
    Ok(id)
}

pub fn summarize(id: i64) -> Result<Value> {
    let r = reports::get(id)?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
    let c: Value = serde_json::from_str(r["config"].as_str().unwrap_or("{}"))?;
    let answers = reports::get_items(id, Some("answer"))?;
    let me = str_or(&c["brand"]["name"], "undefined");
    let brands: Vec<String> = std::iter::once(me.clone())
        .chain(arr(&c["competitors"]).iter().map(crate::js::string))
        .collect();
    let named = |a: &Value, b: &str| arr(&a["brands_named"]).iter().any(|x| x == b);
    let total = {
        let n: usize = answers.iter().map(|a| arr(&a["brands_named"]).len()).sum();
        if n == 0 { 1.0 } else { n as f64 }
    };
    let mut share: Vec<(usize, Value)> = brands
        .iter()
        .map(|b| {
            let m = answers.iter().filter(|a| named(a, b)).count();
            (m, json!({ "brand": b, "mentions": m, "share": fixed_num(m as f64 / total * 100.0, 1) }))
        })
        .collect();
    share.sort_by_key(|x| std::cmp::Reverse(x.0));
    let share: Vec<Value> = share.into_iter().map(|x| x.1).collect();
    let rank = share
        .iter()
        .position(|s| s["brand"] == me.as_str())
        .map(|i| i as i64 + 1)
        .unwrap_or(0);
    let rivals: Vec<Value> = arr(&c["competitors"])
        .iter()
        .map(|comp| {
            let comp = crate::js::string(comp);
            let cnt = |f: &dyn Fn(&Value) -> bool| answers.iter().filter(|a| f(a)).count();
            json!({
                "competitor": comp, "they_win": cnt(&|a| named(a, &comp) && !named(a, &me)), "both": cnt(&|a| named(a, &comp) && named(a, &me)),
                "you_win": cnt(&|a| !named(a, &comp) && named(a, &me)),
            })
        })
        .collect();
    let bump = |row: &mut Map<String, Value>, k: &str| {
        let n = row.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
        row.insert(k.to_string(), json!(n + 1));
    };
    let mut months: Vec<(String, Map<String, Value>)> = Vec::new();
    for a in &answers {
        let src = if !a["last"].is_null() {
            str_or(&a["last"], "")
        } else {
            str_or(&a["first"], "")
        };
        let m: String = src.chars().take(7).collect();
        if m.is_empty() {
            continue;
        }
        let ix = match months.iter().position(|x| x.0 == m) {
            Some(i) => i,
            None => {
                months.push((m.clone(), Map::new()));
                months.len() - 1
            }
        };
        for b in arr(&a["brands_named"]) {
            bump(&mut months[ix].1, &crate::js::string(b));
        }
    }
    months.sort_by(|a, b| a.0.cmp(&b.0));
    let over_time: Vec<Value> = months
        .into_iter()
        .map(|(month, row)| {
            let mut m = Map::new();
            m.insert("month".into(), json!(month));
            m.extend(row);
            Value::Object(m)
        })
        .collect();
    let mut cites: Vec<(String, Map<String, Value>)> = Vec::new();
    for a in &answers {
        for s in arr(&a["sources"]) {
            let d = str_or(&s["domain"], "undefined");
            let ix = match cites.iter().position(|x| x.0 == d) {
                Some(i) => i,
                None => {
                    cites.push((d.clone(), Map::new()));
                    cites.len() - 1
                }
            };
            for b in arr(&a["brands_named"]) {
                bump(&mut cites[ix].1, &crate::js::string(b));
            }
            bump(&mut cites[ix].1, "__total");
        }
    }
    let mut by_brand: Vec<(i64, Value)> = cites
        .into_iter()
        .map(|(domain, row)| {
            let t = row.get("__total").and_then(|v| v.as_i64()).unwrap_or(0);
            let mut m = Map::new();
            m.insert("domain".into(), json!(domain));
            m.extend(row);
            (t, Value::Object(m))
        })
        .collect();
    by_brand.sort_by_key(|x| std::cmp::Reverse(x.0));
    let sources_by_brand: Vec<Value> = by_brand.into_iter().take(200).map(|x| x.1).collect();
    let mentions_n = share
        .iter()
        .find(|s| s["brand"] == me.as_str())
        .map(|s| s["mentions"].clone())
        .unwrap_or(json!(0));
    let citations: f64 = reports::get_items(id, Some("cited_page"))?
        .iter()
        .map(|p| crate::js::number(&p["count"]))
        .sum();
    let my_share = share
        .iter()
        .find(|s| s["brand"] == me.as_str())
        .map(|s| s["share"].clone())
        .unwrap_or(json!(0));
    let total_mentions: i64 = share
        .iter()
        .map(|s| s["mentions"].as_i64().unwrap_or(0))
        .sum();
    let summary = json!({
        "answers": answers.len(), "share": share, "rank": rank, "low_data": total_mentions < 30, "rivals": rivals, "overTime": over_time,
        "sourcesByBrand": sources_by_brand, "mentions": mentions_n, "citations": db::num(citations), "demand": reports::get_items(id, Some("demand"))?,
    });
    reports::update(
        id,
        &[(
            "summary",
            json!({ "answers": summary["answers"], "rank": rank, "mentions": summary["mentions"], "share": my_share }),
        )],
    )?;
    Ok(summary)
}

pub async fn suggest_competitors(
    website: &str,
    location_code: f64,
    language_code: &str,
) -> Result<(Vec<Value>, f64)> {
    let task = json!({ "target": clean_domain(website), "location_code": db::num(location_code), "language_code": language_code, "limit": 8, "exclude_top_domains": true });
    let (results, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/competitors_domain/live",
        task,
        &Opts::tool("ai-visibility").cache(7 * 86400),
    )
    .await?;
    let domains = results
        .first()
        .map(|r| {
            arr(&r["items"])
                .iter()
                .map(|i| json!(str_or(&i["domain"], "undefined")))
                .collect()
        })
        .unwrap_or_default();
    Ok((domains, cost))
}

pub async fn brand_from_website(website: &str) -> String {
    static OG1: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)property=["']og:site_name["'][^>]*content=["']([^"']+)"#).unwrap()
    });
    static OG2: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)content=["']([^"']+)["'][^>]*property=["']og:site_name"#).unwrap()
    });
    static TITLE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)<title[^>]*>([^<]+)").unwrap());
    let fallback = || {
        clean_domain(website)
            .split('.')
            .next()
            .unwrap_or("")
            .to_string()
    };
    let url = if website.starts_with("http") {
        website.to_string()
    } else {
        format!("https://{website}")
    };
    let res = async {
        let r = dfs::http()
            .get(&url)
            .header("user-agent", "Mozilla/5.0")
            .timeout(Duration::from_secs(8))
            .send()
            .await?;
        Ok::<_, anyhow::Error>(r.text().await?)
    }
    .await;
    let Ok(html) = res else { return fallback() };
    if let Some(og) = OG1
        .captures(&html)
        .or_else(|| OG2.captures(&html))
        .map(|c| c[1].to_string())
        .filter(|s| !s.is_empty())
    {
        return og.trim().to_string();
    }
    let title = TITLE
        .captures(&html)
        .map(|c| c[1].to_string())
        .unwrap_or_default();
    let first = title
        .split(['|', '–', '—', '-'])
        .next()
        .unwrap_or("")
        .to_string();
    if first.is_empty() {
        fallback().trim().to_string()
    } else {
        first.trim().to_string()
    }
}

async fn start_route(r: Req) -> ApiResult {
    if r.b_str("action") == Some("suggest") {
        let website = r.b_or("website", "");
        let name = if website.is_empty() {
            String::new()
        } else {
            brand_from_website(&website).await
        };
        let (domains, cost) = if website.is_empty() {
            (vec![], 0.0)
        } else {
            suggest_competitors(
                &website,
                r.b_num("location_code", 2840.0),
                &r.b_or("language_code", "en"),
            )
            .await?
        };
        return ok(json!({ "brand": name, "competitors": domains, "cost": db::num(cost) }));
    }
    if !util::truthy(&r.b("brand")["name"]) {
        return Err(anyhow!("Brand name required").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert(
        "competitors".into(),
        json!(
            arr(r.b("competitors"))
                .iter()
                .take(5)
                .cloned()
                .collect::<Vec<_>>()
        ),
    );
    c.insert(
        "location_code".into(),
        if util::truthy(r.b("location_code")) {
            db::num(r.b_num("location_code", 0.0))
        } else {
            Value::Null
        },
    );
    c.insert("language_code".into(), json!(r.b_or("language_code", "en")));
    c.insert("window_days".into(), db::num(r.b_num("window_days", 90.0)));
    c.insert(
        "platforms".into(),
        if arr(r.b("platforms")).is_empty() {
            json!(["google", "chat_gpt"])
        } else {
            r.b("platforms").clone()
        },
    );
    c.insert(
        "exclude_branded".into(),
        or(r.b("exclude_branded"), &json!(true)).clone(),
    );
    c.insert("limit".into(), db::num(r.b_num("limit", 200.0)));
    ok(json!({ "id": start_ai_visibility(r.ws, Value::Object(c))? }))
}

async fn get_route(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let Some(rep) = reports::get(id)? else {
        return Err(anyhow!("Not found").into());
    };
    if let Some(kind) = r.q("kind").filter(|s| !s.is_empty()) {
        return ok(json!(reports::get_items(id, Some(kind))?));
    }
    let summary = if rep["status"] == "done" {
        summarize(id)?
    } else {
        db::j(&rep["summary"], json!({}))
    };
    let mut out = rep.clone();
    out["config"] = db::j(&rep["config"], json!({}));
    out["summary"] = summary;
    out["cited_pages"] = json!(reports::get_items(id, Some("cited_page"))?);
    ok(out)
}

fn unique(v: impl IntoIterator<Item = Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

async fn fan_out(r: Req) -> ApiResult {
    let prompt = r.b_str("prompt").unwrap_or("");
    if prompt.trim().is_empty() {
        return Err(anyhow!("Prompt required").into());
    }
    let src: Vec<String> = if arr(r.b("sources")).is_empty() {
        vec!["chatgpt".into(), "mentions".into()]
    } else {
        arr(r.b("sources")).iter().map(crate::js::string).collect()
    };
    let mut out: Vec<Value> = Vec::new();
    let err = |source: &str, e: anyhow::Error| json!({ "source": source, "queries": [], "cost": 0, "error": e.to_string() });
    if src.iter().any(|s| s == "chatgpt") {
        let res: Result<Value> = async {
            let task = json!({ "user_prompt": slice16(prompt, 500), "model_name": "gpt-4.1-mini", "web_search": true, "force_web_search": true, "max_output_tokens": 600 });
            let (result, cost, _) = dfs::one("/v3/ai_optimization/chat_gpt/llm_responses/live", task, &Opts::tool("fan-out").cache(86400)).await?;
            let items = arr(&result["items"]);
            let q = unique(arr(&result["fan_out_queries"]).iter().cloned().chain(items.iter().flat_map(|i| arr(&i["fan_out_queries"]).to_vec())));
            let sources: Vec<String> = arr(&result["search_results"])
                .iter()
                .map(|s| {
                    let u = str_or(&s["url"], "");
                    u.strip_suffix("?utm_source=openai").or_else(|| u.strip_suffix("&utm_source=openai")).map(str::to_string).unwrap_or(u)
                })
                .collect();
            let answer: Vec<String> = items.iter().filter(|i| i["type"] == "message").flat_map(|i| arr(&i["sections"]).iter().map(|s| str_or(&s["text"], "")).collect::<Vec<_>>()).collect();
            let mut answer = answer.join("\n");
            if !sources.is_empty() {
                answer.push_str(&format!("\n\nSources consulted:\n{}", sources.join("\n")));
            }
            Ok(json!({ "source": "ChatGPT web search", "queries": q, "answer": answer, "cost": db::num(cost) }))
        }
        .await;
        out.push(res.unwrap_or_else(|e| err("ChatGPT web search", e)));
    }
    if src.iter().any(|s| s == "mentions") {
        let res: Result<Value> = async {
            let task = json!({
                "target": [{ "keyword": prompt, "search_scope": ["question"], "match_type": "word_match" }], "platform": "chat_gpt", "language_code": "en", "location_code": 2840,
                "limit": 20, "order_by": ["ai_search_volume,desc"],
            });
            let (results, cost, _) = dfs::results("/v3/ai_optimization/llm_mentions/search/live", task, &Opts::tool("fan-out").cache(7 * 86400)).await?;
            let (mut q, mut ents): (Vec<Value>, Vec<Value>) = (vec![], vec![]);
            for r in &results {
                for it in arr(&r["items"]) {
                    q = unique(q.into_iter().chain(arr(&it["fan_out_queries"]).iter().cloned()));
                    ents = unique(ents.into_iter().chain(arr(&it["brand_entities"]).iter().map(|e| e["title"].clone())));
                }
            }
            let total: f64 = results.iter().map(|r| crate::js::number(or(&r["items_count"], &json!(0)))).sum();
            let mut m = Map::new();
            m.insert("source".into(), json!(format!("LLM Mentions database ({} matching ChatGPT answers)", crate::js::number_to_string(total))));
            m.insert("queries".into(), json!(q));
            if !ents.is_empty() {
                m.insert("answer".into(), json!(format!("Brand entities: {}", ents.iter().map(|e| str_or(e, "")).collect::<Vec<_>>().join(", "))));
            }
            m.insert("cost".into(), db::num(cost));
            Ok(Value::Object(m))
        }
        .await;
        out.push(res.unwrap_or_else(|e| err("LLM Mentions database", e)));
    }
    if src.iter().any(|s| s == "ai_mode") {
        let res: Result<Value> = async {
            let task = json!({ "keyword": prompt, "location_code": db::num(r.b_num("location_code", 2840.0)), "language_code": r.b_or("language_code", "en") });
            let (result, cost, _) = dfs::one("/v3/serp/google/ai_mode/live/advanced", task, &Opts::tool("fan-out").cache(86400)).await?;
            let items = arr(&result["items"]);
            let refs: Vec<Value> = items.iter().flat_map(|i| arr(&i["references"]).iter().cloned().chain(arr(&i["items"]).iter().flat_map(|s| arr(&s["references"]).to_vec())).collect::<Vec<_>>()).collect();
            let q = unique(refs.iter().map(|r| json!(format!("{} · {}", str_or(&r["title"], ""), str_or(&r["domain"], "")))));
            let answer = slice16(&items.iter().map(|i| str_or(&i["markdown"], "")).collect::<Vec<_>>().join("\n"), 3000);
            Ok(json!({ "source": "Google AI Mode (cited sources)", "queries": q, "answer": answer, "cost": db::num(cost) }))
        }
        .await;
        out.push(res.unwrap_or_else(|e| err("Google AI Mode", e)));
    }
    ok(json!(out))
}
