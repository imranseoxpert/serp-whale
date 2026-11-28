//! Ahrefs/Semrush-style research tools on DataForSEO (ADR-015):
//! - Content Explorer / Brand Monitoring: Content Analysis API (search, summary, phrase trends).
//! - SERP History: DataForSEO Labs historical SERPs.
//! - Backlink Audit: toxic referring domains and links by spam score, broken backlinks, disavow export (UI).

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::arr;
use crate::util::clean_domain;
use crate::{db, reports};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::routing::post;
use chrono::{Duration as Days, Utc};
use serde_json::{Value, json};

pub fn router() -> Router {
    Router::new()
        .route("/api/content-explorer", post(content_route))
        .route("/api/serp-history", post(serp_history_route))
        .route("/api/backlink-audit", post(backlink_audit_route))
}

fn first(results: &[Value]) -> Value {
    results.first().cloned().unwrap_or(Value::Null)
}

/* ---------------- Content Explorer ---------------- */

/// The strongest of positive / negative / neutral.
fn sentiment_of(types: &Value) -> Value {
    let pick = ["positive", "negative", "neutral"]
        .into_iter()
        .map(|k| (k, types[k].as_f64().unwrap_or(-1.0)))
        .fold(("", -1.0), |a, b| if b.1 > a.1 { b } else { a });
    if pick.1 < 0.0 {
        Value::Null
    } else {
        json!(pick.0)
    }
}

pub fn content_row(i: &Value) -> Value {
    let c = &i["content_info"];
    json!({
        "url": i["url"], "domain": i["domain"], "title": if c["title"].is_null() { c["main_title"].clone() } else { c["title"].clone() },
        "snippet": c["snippet"], "date": c["date_published"], "sentiment": sentiment_of(&c["connotation_types"]),
        "domain_rank": i["domain_rank"], "url_rank": i["url_rank"], "spam_score": i["spam_score"],
        "page_type": arr(&i["page_types"]).first().cloned().unwrap_or(Value::Null), "country": i["country"], "language": i["language"],
        "quality": c["content_quality_score"],
    })
}

async fn content_route(r: Req) -> ApiResult {
    let mut keyword = r.b_nn("keyword", "").trim().to_string();
    if keyword.is_empty() {
        return Err(anyhow!("Enter a topic, phrase or brand").into());
    }
    if crate::util::truthy(r.b("exact")) && !keyword.starts_with('"') {
        keyword = format!("\"{keyword}\"");
    }
    let mut base = json!({ "keyword": keyword });
    if let Some(t) = r.b_str("page_type").filter(|t| !t.is_empty()) {
        base["page_type"] = json!([t]);
    }
    let mut search = base.clone();
    search["limit"] = json!(r.b_num("limit", 100.0).clamp(10.0, 1000.0) as i64);
    search["search_mode"] = json!(if crate::util::truthy(r.b("one_per_domain")) {
        "one_per_domain"
    } else {
        "as_is"
    });
    match r.b_str("sort") {
        Some("date") => search["order_by"] = json!(["content_info.date_published,desc"]),
        Some("rank") => search["order_by"] = json!(["domain_rank,desc"]),
        _ => {}
    }
    let mut summary = base.clone();
    summary["internal_list_limit"] = json!(10);
    let mut trend = base;
    trend["date_from"] = json!(
        (Utc::now() - Days::days(365))
            .format("%Y-%m-%d")
            .to_string()
    );
    trend["date_group"] = json!("month");
    let o = Opts::tool("content-explorer").ws(r.ws).cache(86400);
    let (s, sum, tr) = futures::try_join!(
        dfs::results("/v3/content_analysis/search/live", search, &o),
        dfs::results("/v3/content_analysis/summary/live", summary, &o),
        dfs::results("/v3/content_analysis/phrase_trends/live", trend, &o),
    )?;
    let res = first(&s.0);
    let sm = first(&sum.0);
    let trend: Vec<Value> = tr
        .0
        .iter()
        .map(|t| json!({ "date": t["date"], "total": t["total_count"], "positive": t["connotation_types"]["positive"], "negative": t["connotation_types"]["negative"], "neutral": t["connotation_types"]["neutral"] }))
        .collect();
    ok(json!({
        "keyword": keyword,
        "total": res["total_count"],
        "rows": arr(&res["items"]).iter().map(content_row).collect::<Vec<_>>(),
        "summary": { "total": sm["total_count"], "rank": sm["rank"], "top_domains": sm["top_domains"], "sentiment": sm["connotation_types"],
            "emotions": sm["sentiment_connotations"], "page_types": sm["page_types"], "countries": sm["countries"], "languages": sm["languages"] },
        "trend": trend,
        "cost": db::num(s.1 + sum.1 + tr.1),
    }))
}

/* ---------------- SERP History ---------------- */

pub fn snapshot(s: &Value) -> Value {
    let items = arr(&s["items"]);
    let mut features: Vec<String> = items
        .iter()
        .filter_map(|i| i["type"].as_str())
        .filter(|t| *t != "organic")
        .map(str::to_string)
        .collect();
    features.sort();
    features.dedup();
    let organic: Vec<Value> = items
        .iter()
        .filter(|i| i["type"] == "organic")
        .take(20)
        .map(|i| json!({ "rank": i["rank_group"], "abs": i["rank_absolute"], "domain": i["domain"], "url": i["url"], "title": i["title"], "etv": i["etv"] }))
        .collect();
    let date = s["datetime"]
        .as_str()
        .map(|d| d.chars().take(10).collect::<String>());
    json!({ "date": date, "features": features, "organic": organic, "total_results": s["se_results_count"] })
}

async fn serp_history_route(r: Req) -> ApiResult {
    let keyword = r.b_nn("keyword", "").trim().to_lowercase();
    if keyword.is_empty() {
        return Err(anyhow!("Enter a keyword").into());
    }
    let months = r.b_num("months", 12.0).clamp(1.0, 36.0) as i64;
    let task = json!({
        "keyword": keyword, "location_code": db::num(r.b_num("location_code", 2840.0)), "language_code": r.b_or("language_code", "en"),
        "date_from": (Utc::now() - Days::days(months * 31)).format("%Y-%m-%d").to_string(),
    });
    let (res, cost, _) = dfs::results(
        "/v3/dataforseo_labs/google/historical_serps/live",
        task,
        &Opts::tool("serp-history").ws(r.ws).cache(86400),
    )
    .await?;
    let mut snaps: Vec<Value> = arr(&first(&res)["items"]).iter().map(snapshot).collect();
    snaps.sort_by(|a, b| a["date"].as_str().cmp(&b["date"].as_str()));
    ok(json!({ "keyword": keyword, "snapshots": snaps, "cost": db::num(cost) }))
}

/* ---------------- Backlink Audit ---------------- */

async fn backlink_audit_route(r: Req) -> ApiResult {
    let target = clean_domain(&r.b_nn("target", ""));
    if target.is_empty() {
        return Err(anyhow!("Enter a domain to audit").into());
    }
    let threshold = r.b_num("threshold", 50.0).clamp(1.0, 100.0) as i64;
    let config = json!({ "target": target, "threshold": threshold, "include_subdomains": !matches!(r.b("include_subdomains"), Value::Bool(false)) });
    let id = reports::create(r.ws, "backlink-audit", &r.b_or("name", &target), &config, 4)?;
    reports::run_job(id, audit_job);
    ok(json!({ "id": id }))
}

async fn audit_job(ctx: reports::JobCtx) -> Result<Value> {
    let c = &ctx.config;
    let target = c["target"].as_str().unwrap_or("").to_string();
    let threshold = c["threshold"].as_i64().unwrap_or(50);
    let sub = c["include_subdomains"].as_bool().unwrap_or(true);
    let o = Opts::tool("backlink-audit").ws(ctx.ws);
    let base = json!({ "target": target, "include_subdomains": sub });
    let with = |extra: Value| {
        let mut t = base.clone();
        if let (Some(t), Value::Object(e)) = (t.as_object_mut(), extra) {
            t.extend(e);
        }
        t
    };
    let (sum, cost, _) = dfs::results("/v3/backlinks/summary/live", base.clone(), &o).await?;
    ctx.cost(cost);
    ctx.progress(1, None);
    let s = first(&sum);
    let (rd, cost, _) = dfs::results(
        "/v3/backlinks/referring_domains/live",
        with(json!({ "limit": 1000, "order_by": ["backlinks_spam_score,desc"], "filters": ["backlinks_spam_score", ">=", threshold] })),
        &o,
    )
    .await?;
    ctx.cost(cost);
    ctx.progress(2, None);
    let rd = first(&rd);
    let rows: Vec<(Option<String>, Value)> = arr(&rd["items"])
        .iter()
        .map(|d| (d["domain"].as_str().map(str::to_string), json!({ "domain": d["domain"], "spam": d["backlinks_spam_score"], "rank": d["rank"], "backlinks": d["backlinks"], "first_seen": d["first_seen"], "pages": d["referring_pages"] })))
        .collect();
    reports::add_items(ctx.id, "toxic_domain", &rows)?;
    let (tl, cost, _) = dfs::results(
        "/v3/backlinks/backlinks/live",
        with(json!({ "limit": 1000, "mode": "as_is", "order_by": ["backlink_spam_score,desc"], "filters": ["backlink_spam_score", ">=", threshold] })),
        &o,
    )
    .await?;
    ctx.cost(cost);
    ctx.progress(3, None);
    let tl = first(&tl);
    let link = |b: &Value| json!({ "from": b["url_from"], "domain": b["domain_from"], "to": b["url_to"], "status": b["url_to_status_code"], "spam": b["backlink_spam_score"], "anchor": b["anchor"], "dofollow": b["dofollow"], "rank": b["rank"], "first_seen": b["first_seen"] });
    let rows: Vec<(Option<String>, Value)> =
        arr(&tl["items"]).iter().map(|b| (None, link(b))).collect();
    reports::add_items(ctx.id, "toxic_link", &rows)?;
    let (br, cost, _) = dfs::results(
        "/v3/backlinks/backlinks/live",
        with(json!({ "limit": 1000, "mode": "as_is", "order_by": ["rank,desc"], "filters": ["is_broken", "=", true] })),
        &o,
    )
    .await?;
    ctx.cost(cost);
    ctx.progress(4, None);
    let br = first(&br);
    let rows: Vec<(Option<String>, Value)> =
        arr(&br["items"]).iter().map(|b| (None, link(b))).collect();
    reports::add_items(ctx.id, "broken", &rows)?;
    Ok(json!({
        "target": target, "threshold": threshold, "rank": s["rank"], "backlinks": s["backlinks"], "referring_domains": s["referring_domains"],
        "spam_score": s["backlinks_spam_score"], "broken_backlinks": s["broken_backlinks"], "broken_pages": s["broken_pages"],
        "nofollow_domains": s["referring_domains_nofollow"], "toxic_domains": rd["total_count"], "toxic_links": tl["total_count"], "broken_total": br["total_count"],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_rows() {
        let i = json!({ "url": "https://a.com/p", "domain": "a.com", "page_types": ["blogs", "news"], "domain_rank": 300,
            "content_info": { "title": null, "main_title": "Main", "snippet": "s", "date_published": "2026-05-01 10:00:00 +00:00",
                "connotation_types": { "positive": 0.2, "negative": 0.7, "neutral": 0.1 } } });
        let r = content_row(&i);
        assert_eq!(
            (
                r["title"].as_str(),
                r["sentiment"].as_str(),
                r["page_type"].as_str()
            ),
            (Some("Main"), Some("negative"), Some("blogs"))
        );
        assert_eq!(sentiment_of(&json!({})), Value::Null);
    }

    #[test]
    fn serp_snapshots() {
        let s = json!({ "datetime": "2026-07-14 02:15:48 +00:00", "se_results_count": 1000, "items": [
            { "type": "ai_overview", "rank_absolute": 1 },
            { "type": "organic", "rank_group": 1, "rank_absolute": 2, "domain": "a.com", "url": "https://a.com", "title": "A" },
            { "type": "people_also_ask", "rank_absolute": 3 },
            { "type": "organic", "rank_group": 2, "rank_absolute": 4, "domain": "b.com", "url": "https://b.com", "title": "B" } ] });
        let v = snapshot(&s);
        assert_eq!(v["date"], json!("2026-07-14"));
        assert_eq!(v["features"], json!(["ai_overview", "people_also_ask"]));
        assert_eq!(v["organic"][1]["domain"], json!("b.com"));
    }
}
