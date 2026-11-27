//! Ports of src/lib/tools/{competitors,bulk-analysis}.ts and the routes traffic-analytics, backlinks,
//! backlink-gap, content-gap, bulk-analysis.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::{arr, or, str_or};
use crate::util::clean_domain;
use crate::{db, reports, util};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::routing::post;
use serde_json::{Map, Value, json};

pub fn router() -> Router {
    Router::new()
        .route("/api/traffic-analytics", post(traffic_route))
        .route("/api/backlinks", post(backlinks_route))
        .route("/api/backlink-gap", post(backlink_gap_route))
        .route("/api/content-gap", post(content_gap_route))
        .route("/api/bulk-analysis", post(bulk_route))
}

fn c(tool: &str) -> Opts {
    Opts::tool(tool).cache(86400)
}

/// `{ target, ...loc, ...rest }` in that key order.
fn task(target: &str, loc: &(Value, Value), rest: Value) -> Value {
    let mut m = Map::new();
    m.insert("target".into(), json!(target));
    m.insert("location_code".into(), loc.0.clone());
    m.insert("language_code".into(), loc.1.clone());
    if let Value::Object(r) = rest {
        m.extend(r);
    }
    Value::Object(m)
}

/// Copy `src[key]` into `m[name]` only when present (JS drops `undefined`).
fn copy(m: &mut Map<String, Value>, name: &str, src: &Value, key: &str) {
    crate::js::put(m, name, src.get(key).cloned());
}

fn first_items(results: &[Value]) -> Vec<Value> {
    results
        .first()
        .map(|r| arr(&r["items"]).to_vec())
        .unwrap_or_default()
}

fn or_obj(v: &Value) -> Value {
    or(v, &json!({})).clone()
}

/// JS default parameter: missing → default, anything else (null included) as given.
fn param(r: &Req, key: &str, d: Value) -> Value {
    r.body.get(key).cloned().unwrap_or(d)
}

/// `Math.min(1000, x ?? d)` (null → d).
fn min1000(v: &Value, d: f64) -> Value {
    let n = if v.is_null() { d } else { crate::js::number(v) };
    db::num(n.min(1000.0))
}

/* ---------------- traffic analytics ---------------- */

pub async fn traffic_overview(target: &str, loc: &(Value, Value)) -> Result<Value> {
    let t = clean_domain(target);
    let opts = c("traffic-analytics");
    let (ov, hist) = futures::try_join!(
        dfs::results(
            "/v3/dataforseo_labs/google/domain_rank_overview/live",
            task(&t, loc, json!({})),
            &opts
        ),
        dfs::results(
            "/v3/dataforseo_labs/google/historical_rank_overview/live",
            task(&t, loc, json!({})),
            &opts
        ),
    )?;
    let item = first_items(&ov.0)
        .into_iter()
        .next()
        .unwrap_or_else(|| json!({}));
    let history: Vec<Value> = first_items(&hist.0)
        .iter()
        .map(|h| {
            let mut m = Map::new();
            copy(&mut m, "year", h, "year");
            copy(&mut m, "month", h, "month");
            m.insert("organic".into(), or_obj(&h["metrics"]["organic"]));
            m.insert("paid".into(), or_obj(&h["metrics"]["paid"]));
            Value::Object(m)
        })
        .collect();
    Ok(
        json!({ "target": t, "organic": or_obj(&item["metrics"]["organic"]), "paid": or_obj(&item["metrics"]["paid"]), "history": history, "cost": db::num(ov.1 + hist.1) }),
    )
}

pub async fn ranked_keywords(target: &str, loc: &(Value, Value), r: &Req) -> Result<Value> {
    let mut t = task(
        &clean_domain(target),
        loc,
        json!({
            "limit": min1000(r.b("limit"), 500.0), "offset": or(r.b("offset"), &json!(0)),
            "order_by": or(r.b("order_by"), &json!(["ranked_serp_element.serp_item.etv,desc"])), "load_rank_absolute": true,
        }),
    );
    if !arr(r.b("filters")).is_empty() {
        t["filters"] = r.b("filters").clone();
    }
    if !arr(r.b("item_types")).is_empty() {
        t["item_types"] = r.b("item_types").clone();
    }
    let (results, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/ranked_keywords/live",
        t,
        &c("traffic-analytics"),
    )
    .await?;
    let r0 = results.first().cloned().unwrap_or_else(|| json!({}));
    let rows: Vec<Value> = arr(&r0["items"])
        .iter()
        .map(|it| {
            let kd = &it["keyword_data"];
            let ki = &kd["keyword_info"];
            let se = &it["ranked_serp_element"]["serp_item"];
            let keyword = str_or(&kd["keyword"], "");
            let mut m = Map::new();
            m.insert("keyword".into(), json!(keyword));
            m.insert(
                "position".into(),
                or(&se["rank_absolute"], &se["rank_group"]).clone(),
            );
            m.insert(
                "prev_position".into(),
                se["rank_changes"]["previous_rank_absolute"].clone(),
            );
            copy(&mut m, "type", se, "type");
            m.insert("url".into(), se["url"].clone());
            m.insert("title".into(), se["title"].clone());
            m.insert("volume".into(), ki["search_volume"].clone());
            m.insert("cpc".into(), ki["cpc"].clone());
            m.insert(
                "kd".into(),
                kd["keyword_properties"]["keyword_difficulty"].clone(),
            );
            m.insert(
                "intent".into(),
                kd["search_intent_info"]["main_intent"].clone(),
            );
            m.insert("etv".into(), se["etv"].clone());
            m.insert("trend".into(), ki["monthly_searches"].clone());
            m.insert(
                "word_count".into(),
                json!(crate::tools::keywords::split_ws_len(&keyword)),
            );
            m.insert(
                "serp_features".into(),
                or(&kd["serp_info"]["serp_item_types"], &json!([])).clone(),
            );
            Value::Object(m)
        })
        .collect();
    let total = if r0["total_count"].is_null() {
        json!(rows.len())
    } else {
        r0["total_count"].clone()
    };
    Ok(
        json!({ "rows": rows, "total": total, "metrics": or_obj(&r0["metrics"]), "cost": db::num(cost) }),
    )
}

fn organic_row(it: &Value, head: &[(&str, &str)], fields: &[&str]) -> Value {
    let m0 = &it["metrics"]["organic"];
    let mut m = Map::new();
    for (name, key) in head {
        copy(&mut m, name, it, key);
    }
    for f in fields {
        let (name, key) = match *f {
            "keywords" => ("keywords", "count"),
            other => (other, other),
        };
        m.insert(name.into(), or(&m0[key], &json!(0)).clone());
    }
    Value::Object(m)
}

pub async fn relevant_pages(target: &str, loc: &(Value, Value)) -> Result<Value> {
    let t = task(
        &clean_domain(target),
        loc,
        json!({ "limit": 200, "order_by": ["metrics.organic.etv,desc"] }),
    );
    let (results, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/relevant_pages/live",
        t,
        &c("traffic-analytics"),
    )
    .await?;
    let fields = [
        "etv",
        "keywords",
        "pos_1",
        "pos_2_3",
        "pos_4_10",
        "pos_11_20",
        "is_new",
        "is_lost",
        "is_up",
        "is_down",
    ];
    let rows: Vec<Value> = first_items(&results)
        .iter()
        .map(|it| organic_row(it, &[("page", "page_address")], &fields))
        .collect();
    Ok(json!({ "rows": rows, "cost": db::num(cost) }))
}

pub async fn competitors_domain(target: &str, loc: &(Value, Value)) -> Result<Value> {
    let t = task(
        &clean_domain(target),
        loc,
        json!({ "limit": 100, "exclude_top_domains": true, "order_by": ["intersections,desc"] }),
    );
    let (results, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/competitors_domain/live",
        t,
        &c("traffic-analytics"),
    )
    .await?;
    let rows: Vec<Value> = first_items(&results)
        .iter()
        .map(|it| {
            let (m0, f) = (
                &it["metrics"]["organic"],
                &it["full_domain_metrics"]["organic"],
            );
            let mut m = Map::new();
            for k in ["domain", "avg_position", "intersections", "sum_position"] {
                copy(&mut m, k, it, k);
            }
            m.insert("common_etv".into(), or(&m0["etv"], &json!(0)).clone());
            m.insert(
                "common_keywords".into(),
                or(&m0["count"], &json!(0)).clone(),
            );
            m.insert("total_etv".into(), or(&f["etv"], &json!(0)).clone());
            m.insert("total_keywords".into(), or(&f["count"], &json!(0)).clone());
            Value::Object(m)
        })
        .collect();
    Ok(json!({ "rows": rows, "cost": db::num(cost) }))
}

pub async fn subdomains(target: &str, loc: &(Value, Value)) -> Result<Value> {
    let t = task(
        &clean_domain(target),
        loc,
        json!({ "limit": 100, "order_by": ["metrics.organic.etv,desc"] }),
    );
    let (results, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/subdomains/live",
        t,
        &c("traffic-analytics"),
    )
    .await?;
    let rows: Vec<Value> = first_items(&results)
        .iter()
        .map(|it| {
            organic_row(
                it,
                &[("subdomain", "subdomain")],
                &["etv", "keywords", "pos_1", "pos_2_3", "pos_4_10"],
            )
        })
        .collect();
    Ok(json!({ "rows": rows, "cost": db::num(cost) }))
}

fn loc_of(r: &Req) -> (Value, Value) {
    (
        db::num(r.b_num("location_code", 2840.0)),
        json!(r.b_or("language_code", "en")),
    )
}

async fn traffic_route(r: Req) -> ApiResult {
    let target = r.b_or("target", "");
    if target.is_empty() {
        return Err(anyhow!("Target domain required").into());
    }
    let loc = loc_of(&r);
    let out = match r.b_str("section") {
        Some("overview") => traffic_overview(&target, &loc).await?,
        Some("keywords") => ranked_keywords(&target, &loc, &r).await?,
        Some("pages") => relevant_pages(&target, &loc).await?,
        Some("competitors") => competitors_domain(&target, &loc).await?,
        Some("subdomains") => subdomains(&target, &loc).await?,
        _ => return Err(anyhow!("Unknown section").into()),
    };
    ok(out)
}

/* ---------------- content gap ---------------- */

pub async fn content_gap(
    mine: &str,
    competitors: &[Value],
    loc: &(Value, Value),
    mode: &str,
    limit: Value,
) -> Result<Value> {
    let mut out: Map<String, Value> = Map::new();
    let mut cost = 0.0;
    for comp in competitors.iter().take(5) {
        let comp = clean_domain(&crate::js::string(comp));
        let mut m = Map::new();
        m.insert("target1".into(), json!(comp));
        m.insert("target2".into(), json!(clean_domain(mine)));
        m.insert("location_code".into(), loc.0.clone());
        m.insert("language_code".into(), loc.1.clone());
        m.insert("intersections".into(), json!(mode != "missing"));
        m.insert("limit".into(), limit.clone());
        m.insert(
            "order_by".into(),
            json!(["first_domain_serp_element.etv,desc"]),
        );
        if mode == "weak" {
            m.insert(
                "filters".into(),
                json!([["second_domain_serp_element.rank_absolute", ">", 10]]),
            );
        }
        let (results, c1, _) = dfs::results(
            "/v3/dataforseo_labs/google/domain_intersection/live",
            Value::Object(m),
            &c("content-gap"),
        )
        .await?;
        cost += c1;
        for it in first_items(&results) {
            let kd = &it["keyword_data"];
            let ki = &kd["keyword_info"];
            let (a, b) = (
                &it["first_domain_serp_element"],
                &it["second_domain_serp_element"],
            );
            let kw = str_or(&kd["keyword"], "undefined");
            let mut row = out.get(&kw).cloned().unwrap_or_else(|| {
                json!({
                    "keyword": kw, "volume": ki["search_volume"], "cpc": ki["cpc"], "kd": kd["keyword_properties"]["keyword_difficulty"],
                    "intent": kd["search_intent_info"]["main_intent"], "my_position": b["rank_absolute"], "my_url": b["url"],
                    "competitors": {}, "competitor_count": 0, "best_competitor_pos": null,
                })
            });
            let mut entry = Map::new();
            copy(&mut entry, "position", a, "rank_absolute");
            copy(&mut entry, "url", a, "url");
            copy(&mut entry, "etv", a, "etv");
            if let Some(cm) = row["competitors"].as_object_mut() {
                cm.insert(comp.clone(), Value::Object(entry));
            }
            row["competitor_count"] =
                json!(row["competitors"].as_object().map(|o| o.len()).unwrap_or(0));
            let pos = crate::js::number(or(&a["rank_absolute"], &json!(999)));
            row["best_competitor_pos"] = if row["best_competitor_pos"].is_null() {
                db::num(pos)
            } else {
                db::num(crate::js::number(&row["best_competitor_pos"]).min(pos))
            };
            out.insert(kw, row);
        }
    }
    Ok(
        json!({ "rows": out.into_iter().map(|(_, v)| v).collect::<Vec<_>>(), "cost": db::num(cost) }),
    )
}

async fn content_gap_route(r: Req) -> ApiResult {
    let mine = r.b_or("mine", "");
    if mine.is_empty() || arr(r.b("competitors")).is_empty() {
        return Err(anyhow!("Your domain and at least one competitor are required").into());
    }
    let mode = r.b_nn("mode", "missing");
    ok(content_gap(
        &mine,
        arr(r.b("competitors")),
        &loc_of(&r),
        &mode,
        param(&r, "limit", json!(500)),
    )
    .await?)
}

/* ---------------- backlinks ---------------- */

pub fn build_filters(filters: &[Value]) -> Option<Value> {
    let mut parts: Vec<Value> = Vec::new();
    for f in filters {
        if f["field"] == "" || f["value"] == "" || f.get("value").is_none() {
            continue;
        }
        if !parts.is_empty() {
            parts.push(json!("and"));
        }
        parts.push(json!([f["field"], f["op"], f["value"]]));
    }
    (!parts.is_empty()).then(|| Value::Array(parts))
}

fn ymd_days_ago(days: i64) -> String {
    util::days_ago_iso(days)
}

pub async fn backlinks_summary(target: &str, include_subdomains: Value) -> Result<Value> {
    let t = clean_domain(target);
    let range = json!({ "date_from": ymd_days_ago(365), "date_to": util::today_iso() });
    let nl_task = json!({ "target": t, "include_subdomains": include_subdomains, "date_from": range["date_from"], "date_to": range["date_to"], "group_range": "month" });
    let hist_task =
        json!({ "target": t, "date_from": range["date_from"], "date_to": range["date_to"] });
    let soft = Opts::tool("backlinks").cache(86400).no_throw();
    let hard = c("backlinks");
    let (sum, nl, hist) = futures::try_join!(
        dfs::one(
            "/v3/backlinks/summary/live",
            json!({ "target": t, "include_subdomains": include_subdomains, "internal_list_limit": 10, "backlinks_status_type": "live" }),
            &hard
        ),
        dfs::one(
            "/v3/backlinks/timeseries_new_lost_summary/live",
            nl_task,
            &soft
        ),
        dfs::one("/v3/backlinks/history/live", hist_task, &soft),
    )?;
    Ok(json!({
        "target": t, "summary": or_obj(&sum.0), "new_lost": or(&nl.0["items"], &json!([])), "history": or(&hist.0["items"], &json!([])),
        "cost": db::num(sum.1 + nl.1 + hist.1),
    }))
}

fn listing(results: &[Value], cost: f64) -> Value {
    let r0 = results.first().cloned().unwrap_or_else(|| json!({}));
    json!({ "rows": or(&r0["items"], &json!([])), "total": or(&r0["total_count"], &json!(0)), "cost": db::num(cost) })
}

pub async fn backlinks_list(target: &str, r: &Req) -> Result<Value> {
    let mut t = json!({
        "target": clean_domain(target), "mode": or(r.b("mode"), &json!("one_per_domain")), "limit": min1000(r.b("limit"), 200.0),
        "offset": or(r.b("offset"), &json!(0)), "order_by": or(r.b("order_by"), &json!(["rank,desc"])),
        "include_subdomains": or(r.b("include_subdomains"), &json!(true)), "backlinks_status_type": or(r.b("status"), &json!("live")),
    });
    if let Some(f) = build_filters(arr(r.b("filters"))) {
        t["filters"] = f;
    }
    let (results, cost, _) =
        dfs::results("/v3/backlinks/backlinks/live", t, &c("backlinks")).await?;
    Ok(listing(&results, cost))
}

pub async fn referring_domains(target: &str, r: &Req) -> Result<Value> {
    let mut t = json!({
        "target": clean_domain(target), "limit": min1000(r.b("limit"), 200.0), "offset": or(r.b("offset"), &json!(0)),
        "order_by": or(r.b("order_by"), &json!(["rank,desc"])), "include_subdomains": or(r.b("include_subdomains"), &json!(true)), "backlinks_status_type": "live",
    });
    if let Some(f) = build_filters(arr(r.b("filters"))) {
        t["filters"] = f;
    }
    let (results, cost, _) =
        dfs::results("/v3/backlinks/referring_domains/live", t, &c("backlinks")).await?;
    Ok(listing(&results, cost))
}

async fn simple_listing(path: &str, target: &str, limit: Value, extra: Value) -> Result<Value> {
    let mut t = json!({ "target": clean_domain(target), "limit": limit });
    if let Value::Object(e) = extra {
        t.as_object_mut().expect("object").extend(e);
    }
    let (results, cost, _) = dfs::results(path, t, &c("backlinks")).await?;
    Ok(listing(&results, cost))
}

async fn backlinks_route(r: Req) -> ApiResult {
    let target = r.b_or("target", "");
    if target.is_empty() {
        return Err(anyhow!("Target required").into());
    }
    let out = match r.b_str("section") {
        Some("summary") => {
            backlinks_summary(&target, or(r.b("include_subdomains"), &json!(true)).clone()).await?
        }
        Some("backlinks") => backlinks_list(&target, &r).await?,
        Some("referring_domains") => referring_domains(&target, &r).await?,
        Some("anchors") => {
            simple_listing(
                "/v3/backlinks/anchors/live",
                &target,
                param(&r, "limit", json!(200)),
                json!({ "order_by": ["backlinks,desc"], "include_subdomains": true }),
            )
            .await?
        }
        Some("pages") => {
            simple_listing(
                "/v3/backlinks/domain_pages_summary/live",
                &target,
                param(&r, "limit", json!(200)),
                json!({ "order_by": ["backlinks,desc"], "include_subdomains": true }),
            )
            .await?
        }
        Some("competitors") => {
            simple_listing(
                "/v3/backlinks/competitors/live",
                &target,
                param(&r, "limit", json!(50)),
                json!({ "order_by": ["rank,desc"], "exclude_large_domains": true }),
            )
            .await?
        }
        _ => return Err(anyhow!("Unknown section").into()),
    };
    ok(out)
}

pub async fn backlink_gap(mine: &str, competitors: &[Value], r: &Req) -> Result<Value> {
    let mut targets = Map::new();
    for (i, comp) in competitors.iter().take(20).enumerate() {
        targets.insert(
            (i + 1).to_string(),
            json!(clean_domain(&crate::js::string(comp))),
        );
    }
    let mode = if r.b_nn("mode", "any") == "all" {
        "all"
    } else {
        "partial"
    };
    let mut t = json!({
        "targets": targets, "exclude_targets": [clean_domain(mine)], "limit": min1000(r.b("limit"), 200.0), "offset": or(r.b("offset"), &json!(0)),
        "order_by": ["1.rank,desc"], "exclude_internal_backlinks": true, "intersection_mode": mode,
    });
    if let Some(f) = build_filters(arr(r.b("filters"))) {
        t["filters"] = f;
    }
    let (results, cost, _) = dfs::results(
        "/v3/backlinks/domain_intersection/live",
        t,
        &c("backlink-gap"),
    )
    .await?;
    let r0 = results.first().cloned().unwrap_or_else(|| json!({}));
    let rows: Vec<Value> = arr(&r0["items"])
        .iter()
        .map(|it| {
            let inter = or(&it["domain_intersection"], it);
            let mut entries: Vec<(u64, &String, &Value)> = inter
                .as_object()
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, d)| {
                            k.parse::<u64>()
                                .ok()
                                .filter(|_| k.chars().all(|c| c.is_ascii_digit()))
                                .map(|n| (n, k, d))
                        })
                        .collect()
                })
                .unwrap_or_default();
            entries.sort_by_key(|e| e.0);
            let mut row = Map::new();
            row.insert("domain".into(), json!(""));
            row.insert("rank".into(), json!(0));
            row.insert("competitor_count".into(), json!(0));
            for (_, k, d) in entries {
                if !d.is_object() {
                    continue;
                }
                if !util::truthy(&row["domain"]) {
                    row.insert("domain".into(), d["target"].clone());
                }
                let mut cell = Map::new();
                crate::js::put(&mut cell, "domain", targets.get(k).cloned());
                copy(&mut cell, "backlinks", d, "backlinks");
                copy(&mut cell, "rank", d, "rank");
                copy(&mut cell, "first_seen", d, "first_seen");
                copy(&mut cell, "spam", d, "backlinks_spam_score");
                row.insert(format!("c{k}"), Value::Object(cell));
                let rank = crate::js::number(or(&row["rank"], &json!(0)))
                    .max(crate::js::number(or(&d["rank"], &json!(0))));
                row.insert("rank".into(), db::num(rank));
                let n = crate::js::number(&row["competitor_count"]) + 1.0;
                row.insert("competitor_count".into(), db::num(n));
            }
            Value::Object(row)
        })
        .collect();
    Ok(
        json!({ "rows": rows, "targets": targets, "total": or(&r0["total_count"], &json!(0)), "cost": db::num(cost) }),
    )
}

async fn backlink_gap_route(r: Req) -> ApiResult {
    let mine = r.b_or("mine", "");
    if mine.is_empty() || arr(r.b("competitors")).is_empty() {
        return Err(anyhow!("Your domain and at least one competitor are required").into());
    }
    ok(backlink_gap(&mine, arr(r.b("competitors")), &r).await?)
}

/* ---------------- bulk analysis ---------------- */

pub fn start_bulk_analysis(ws: i64, mut cfg: Value) -> Result<i64> {
    let mut targets: Vec<String> = Vec::new();
    for t in arr(&cfg["targets"]) {
        let t = crate::js::string(t).trim().to_string();
        if !t.is_empty() && !targets.contains(&t) {
            targets.push(t);
        }
    }
    targets.truncate(1000);
    cfg["targets"] = json!(targets);
    let name = if util::truthy(&cfg["name"]) {
        crate::js::string(&cfg["name"])
    } else {
        format!("{} targets · bulk analysis", targets.len())
    };
    let id = reports::create(ws, "bulk-analysis", &name, &cfg, targets.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let mut rows: Map<String, Value> = Map::new();
        for t in &targets {
            let bare = t
                .strip_prefix("https://")
                .or_else(|| t.strip_prefix("http://"))
                .unwrap_or(t);
            rows.insert(
                t.clone(),
                json!({ "target": t, "domain": clean_domain(t), "is_url": bare.contains('/') }),
            );
        }
        let opts = Opts::tool("bulk-analysis").cache(86400);
        let apply =
            |rows: &mut Map<String, Value>, results: &[Value], f: &dyn Fn(&Value, &mut Value)| {
                for r in results {
                    for it in arr(&r["items"]) {
                        let key = crate::js::string(&it["target"]);
                        let row = if rows.contains_key(&key) {
                            rows.get_mut(&key)
                        } else {
                            let d = clean_domain(&key);
                            rows.values_mut().find(|x| x["domain"] == d.as_str())
                        };
                        if let Some(row) = row {
                            f(it, row);
                        }
                    }
                }
            };
        let flag = |k: &str| util::truthy(&cfg[k]);
        let mut done = 0;
        for batch in targets.chunks(1000) {
            if ctx.cancelled() {
                break;
            }
            let tb = json!({ "targets": batch });
            if flag("backlinks") {
                let (res, cost, _) =
                    dfs::results("/v3/backlinks/bulk_backlinks/live", tb.clone(), &opts).await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| {
                    row["backlinks"] = it["backlinks"].clone()
                });
            }
            if flag("referring_domains") {
                let (res, cost, _) = dfs::results(
                    "/v3/backlinks/bulk_referring_domains/live",
                    tb.clone(),
                    &opts,
                )
                .await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| {
                    row["referring_domains"] = it["referring_domains"].clone()
                });
            }
            if flag("ranks") {
                let (res, cost, _) =
                    dfs::results("/v3/backlinks/bulk_ranks/live", tb.clone(), &opts).await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| row["rank"] = it["rank"].clone());
            }
            if flag("spam") {
                let (res, cost, _) =
                    dfs::results("/v3/backlinks/bulk_spam_score/live", tb.clone(), &opts).await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| {
                    row["spam_score"] = it["spam_score"].clone()
                });
            }
            if flag("new_lost") {
                let (res, cost, _) = dfs::results(
                    "/v3/backlinks/bulk_new_lost_backlinks/live",
                    json!({ "targets": batch, "date_from": util::days_ago_iso(30) }),
                    &opts,
                )
                .await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| {
                    row["new_backlinks"] = it["new_backlinks"].clone();
                    row["lost_backlinks"] = it["lost_backlinks"].clone();
                });
            }
            if flag("traffic") {
                let t = json!({ "targets": batch, "location_code": cfg["location_code"], "language_code": cfg["language_code"], "item_types": ["organic", "paid"] });
                let (res, cost, _) = dfs::results(
                    "/v3/dataforseo_labs/google/bulk_traffic_estimation/live",
                    t,
                    &opts,
                )
                .await?;
                ctx.cost(cost);
                apply(&mut rows, &res, &|it, row| {
                    let m = &it["metrics"];
                    row["traffic"] = db::num(
                        (crate::js::number(or(&m["organic"]["etv"], &json!(0))) + 0.5).floor(),
                    );
                    row["keywords"] = or(&m["organic"]["count"], &json!(0)).clone();
                    row["paid_traffic"] = db::num(
                        (crate::js::number(or(&m["paid"]["etv"], &json!(0))) + 0.5).floor(),
                    );
                });
            }
            done += batch.len();
            ctx.progress(done as i64, None);
        }
        let items: Vec<(Option<String>, Value)> =
            rows.into_iter().map(|(k, v)| (Some(k), v)).collect();
        reports::add_items(ctx.id, "row", &items)?;
        Ok(json!({ "targets": targets.len() }))
    });
    Ok(id)
}

async fn bulk_route(r: Req) -> ApiResult {
    let targets = util::parse_lines(&r.b_nn("targets", ""));
    if targets.is_empty() {
        return Err(anyhow!("Paste at least one domain or URL").into());
    }
    if targets.len() > 1000 {
        return Err(anyhow!("Maximum 1,000 targets per run").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert("targets".into(), json!(targets));
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert("language_code".into(), json!(r.b_or("language_code", "en")));
    ok(json!({ "id": start_bulk_analysis(r.ws, Value::Object(c))? }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters() {
        let f = build_filters(&[
            json!({"field":"dofollow","op":"=","value":true}),
            json!({"field":"","op":"=","value":1}),
            json!({"field":"rank","op":">","value":10}),
        ]);
        assert_eq!(
            f,
            Some(json!([["dofollow", "=", true], "and", ["rank", ">", 10]]))
        );
        assert_eq!(build_filters(&[json!({"field":"x","op":"="})]), None);
    }
}
