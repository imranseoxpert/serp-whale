//! Site Audit (ADR-015): crawl a website with the DataForSEO On-Page API and report issues by severity,
//! like the Ahrefs and Semrush site audits. One report per crawl; the crawl runs as a background job that
//! polls the task summary, then stores pages, broken links, duplicates, redirects and non-indexable URLs
//! as report items. A crawl still running when the app quits resumes on the next start.

use crate::api::{ApiResult, Req, ok};
use crate::dfs::{self, Opts};
use crate::js::arr;
use crate::{db, reports};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::routing::post;
use serde_json::{Value, json};
use std::time::Duration;

pub const TOOL: &str = "site-audit";

pub fn router() -> Router {
    Router::new().route("/api/site-audit", post(start_route))
}

/// Resume crawls that were running when the app stopped.
pub fn init() {
    let rows = db::all(
        "SELECT id FROM reports WHERE tool = ? AND status IN ('running','pending')",
        rusqlite::params![TOOL],
    )
    .unwrap_or_default();
    for r in rows {
        if let Some(id) = r["id"].as_i64() {
            reports::run_job(id, audit_job);
        }
    }
}

/// `https://www.example.com/blog` -> ("example.com", Some("https://www.example.com/blog")).
fn target_of(input: &str) -> Result<(String, Option<String>)> {
    let s = input.trim();
    if s.is_empty() {
        return Err(anyhow!("Enter a domain or URL to audit"));
    }
    let with_scheme = if s.contains("://") {
        s.to_string()
    } else {
        format!("https://{s}")
    };
    let u = url::Url::parse(&with_scheme).map_err(|_| anyhow!("Not a valid domain or URL: {s}"))?;
    let host = u
        .host_str()
        .ok_or_else(|| anyhow!("Not a valid domain or URL: {s}"))?
        .to_lowercase();
    let domain = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let start = (u.path() != "/" || u.query().is_some()).then(|| with_scheme.clone());
    Ok((domain, start))
}

/// Imported URLs: every http(s) URL in the text (one per line, CSV, or an XML sitemap), deduplicated, in order.
pub fn urls_of(text: &str, limit: usize) -> Vec<String> {
    let re = regex::Regex::new(r#"https?://[^\s"'<>,;]+"#).expect("static regex");
    let mut seen = std::collections::HashSet::new();
    re.find_iter(text)
        .map(|m| m.as_str().trim_end_matches(['.', ')', ']']).to_string())
        .filter(|u| url::Url::parse(u).is_ok() && seen.insert(u.clone()))
        .take(limit)
        .collect()
}

async fn start_route(r: Req) -> ApiResult {
    let max_pages = r.b_num("max_pages", 100.0).clamp(1.0, MAX_PAGES as f64) as i64;
    let js = crate::util::truthy(r.b("js"));
    let source = r
        .b_str("source")
        .filter(|s| matches!(*s, "robots" | "sitemap" | "urls"))
        .unwrap_or("website");
    let subdomains = crate::util::truthy(r.b("subdomains"));
    let mut config =
        json!({ "source": source, "max_pages": max_pages, "js": js, "subdomains": subdomains });
    let domain = if source == "urls" {
        let urls = urls_of(&r.b_nn("urls", ""), max_pages.min(MAX_LIST) as usize);
        if urls.is_empty() {
            return Err(anyhow!(
                "No URLs found. Import a .txt, .csv or sitemap .xml file with one URL per line."
            )
            .into());
        }
        let (domain, _) = target_of(&urls[0])?;
        config["max_pages"] = json!(urls.len());
        config["urls"] = json!(urls);
        domain
    } else {
        let (domain, start_url) = target_of(&r.b_nn("target", ""))?;
        config["start_url"] = json!(start_url);
        if source == "sitemap" {
            let sm = r.b_nn("sitemap_url", "").trim().to_string();
            if !(sm.starts_with("http://") || sm.starts_with("https://")) {
                return Err(anyhow!(
                    "Enter the full sitemap URL, for example https://{domain}/sitemap.xml"
                )
                .into());
            }
            config["sitemap_url"] = json!(sm);
        }
        domain
    };
    config["target"] = json!(domain);
    let name = r.b_or("name", &domain);
    let total = config["max_pages"].as_i64().unwrap_or(max_pages);
    let id = reports::create(r.ws, TOOL, &name, &config, total)?;
    reports::run_job(id, audit_job);
    ok(json!({ "id": id }))
}

/// Largest crawl DataForSEO is asked for, and largest imported URL list.
pub const MAX_PAGES: i64 = 100_000;
const MAX_LIST: i64 = 20_000;

fn opts(ws: i64) -> Opts {
    Opts::tool(TOOL).ws(ws)
}

async fn audit_job(ctx: reports::JobCtx) -> Result<Value> {
    if ctx.config["source"] == "urls" {
        return list_job(ctx).await;
    }
    let mut config = ctx.config.clone();
    let task_id = match config["task_id"].as_str() {
        Some(t) => t.to_string(),
        None => {
            let mut task = json!({
                "target": config["target"], "max_crawl_pages": config["max_pages"], "load_resources": true,
                "enable_javascript": config["js"], "enable_browser_rendering": config["js"],
                "store_raw_html": false, "check_spell": false,
            });
            if let Some(s) = config["start_url"].as_str() {
                task["start_url"] = json!(s);
            }
            if config["subdomains"] == json!(true) {
                task["allow_subdomains"] = json!(true);
            }
            // Robots.txt sitemap: the site's own sitemap; custom: the URL given. Either way, only sitemap pages.
            match config["source"].as_str() {
                Some("robots") => {
                    task["respect_sitemap"] = json!(true);
                    task["crawl_sitemap_only"] = json!(true);
                }
                Some("sitemap") => {
                    task["respect_sitemap"] = json!(true);
                    task["crawl_sitemap_only"] = json!(true);
                    task["custom_sitemap"] = config["sitemap_url"].clone();
                }
                _ => {}
            }
            let (_, cost, t) = dfs::results("/v3/on_page/task_post", task, &opts(ctx.ws)).await?;
            ctx.cost(cost);
            let id = t["id"]
                .as_str()
                .ok_or_else(|| anyhow!("DataForSEO did not return a crawl task id"))?
                .to_string();
            config["task_id"] = json!(id);
            reports::update(ctx.id, &[("config", config.clone())])?;
            ctx.log(&format!(
                "Crawl started for {} (up to {} pages).",
                config["target"].as_str().unwrap_or(""),
                config["max_pages"]
            ));
            id
        }
    };
    let max = config["max_pages"].as_i64().unwrap_or(100);
    let mut stopped = false;
    let mut last = Value::Null;
    // Pages already shown (a resumed job keeps what it had), in DataForSEO fetch order.
    let mut seen: std::collections::HashSet<String> = reports::get_items(ctx.id, Some("page"))?
        .into_iter()
        .filter_map(|p| p["_key"].as_str().map(str::to_string))
        .collect();
    let mut fetched = seen.len();
    let mut polls = 0u32;
    // Poll the crawl. Large sites can take hours; the job survives restarts through init().
    for _ in 0..2880 {
        if ctx.cancelled() && !stopped {
            let _ = dfs::call(
                "/v3/on_page/force_stop",
                Some(json!([{ "id": task_id }])),
                &opts(ctx.ws).no_throw(),
            )
            .await;
            ctx.log("Stopping the crawl; pages crawled so far will be kept.");
            stopped = true;
        }
        let r = dfs::call(
            &format!("/v3/on_page/summary/{task_id}"),
            None,
            &opts(ctx.ws).no_throw(),
        )
        .await?;
        let res = &r["tasks"][0]["result"][0];
        if res.is_object() {
            let crawled = res["crawl_status"]["pages_crawled"].as_i64().unwrap_or(0);
            ctx.progress(crawled.min(max), Some(max));
            let _ = reports::update(ctx.id, &[("summary", summary_of(res, &task_id))]);
            last = res.clone();
            if res["crawl_progress"] == "finished" {
                break;
            }
            // Results while crawling: new pages on every poll, the other lists about once a minute.
            // Failures are retried on the next poll.
            let _ = sync_pages(&ctx, &task_id, &mut seen, &mut fetched).await;
            if polls.is_multiple_of(4) {
                let _ = sync_others(&ctx, &task_id).await;
            }
            polls += 1;
        }
        tokio::time::sleep(Duration::from_secs(if stopped { 5 } else { 15 })).await;
    }
    if last.is_null() {
        return Err(anyhow!(
            "The crawl did not report any progress. Check the domain and try again."
        ));
    }
    if last["domain_info"]["extended_crawl_status"]
        .as_str()
        .is_some_and(|s| s != "no_errors")
    {
        ctx.log(&format!(
            "Crawler note: {}",
            last["domain_info"]["extended_crawl_status"]
        ));
    }
    collect(&ctx, &task_id).await?;
    let summary = summary_of(&last, &task_id);
    reports::update(ctx.id, &[("summary", summary.clone())])?;
    Ok(summary)
}

/// POST one On-Page task and return result[0] (`items`, `total_items_count`).
async fn page_of(path: &str, task: Value, ws: i64) -> Result<Value> {
    let (res, _, _) = dfs::results(path, task, &opts(ws)).await?;
    Ok(res.into_iter().next().unwrap_or(Value::Null))
}

/// Append pages crawled since the last call, in fetch order (1,000 per request, free on DataForSEO).
async fn sync_pages(
    ctx: &reports::JobCtx,
    id: &str,
    seen: &mut std::collections::HashSet<String>,
    fetched: &mut usize,
) -> Result<()> {
    loop {
        let res = page_of(
            "/v3/on_page/pages",
            json!({ "id": id, "limit": 1000, "offset": *fetched, "order_by": ["fetch_time,asc"] }),
            ctx.ws,
        )
        .await?;
        let items = arr(&res["items"]).to_vec();
        let n = items.len();
        let rows: Vec<(Option<String>, Value)> = items
            .iter()
            .filter(|p| {
                p["url"]
                    .as_str()
                    .is_some_and(|u| seen.insert(u.to_string()))
            })
            .map(|p| (p["url"].as_str().map(str::to_string), page_row(p)))
            .collect();
        reports::add_items(ctx.id, "page", &rows)?;
        *fetched += n;
        if n < 1000 || *fetched >= MAX_PAGES as usize {
            return Ok(());
        }
    }
}

/// Replace the broken-link, duplicate, non-indexable and redirect lists with the current ones.
async fn sync_others(ctx: &reports::JobCtx, id: &str) -> Result<()> {
    let links = page_of(
        "/v3/on_page/links",
        json!({ "id": id, "limit": 1000, "filters": ["is_broken", "=", true] }),
        ctx.ws,
    )
    .await?;
    let rows: Vec<(Option<String>, Value)> = arr(&links["items"])
        .iter()
        .map(|l| (None, json!({ "from": l["link_from"], "to": l["link_to"], "type": l["type"], "status": l["page_to_status_code"], "dofollow": l["dofollow"], "anchor": l["text"] })))
        .collect();
    reports::delete_items(ctx.id, Some("broken_link"))?;
    reports::add_items(ctx.id, "broken_link", &rows)?;
    for (kind, ty) in [
        ("dup_title", "duplicate_title"),
        ("dup_desc", "duplicate_description"),
    ] {
        let res = page_of(
            "/v3/on_page/duplicate_tags",
            json!({ "id": id, "type": ty, "limit": 1000 }),
            ctx.ws,
        )
        .await?;
        let rows: Vec<(Option<String>, Value)> = arr(&res["items"])
            .iter()
            .map(|d| {
                let urls: Vec<Value> = arr(&d["pages"]).iter().map(|p| p["url"].clone()).collect();
                (
                    None,
                    json!({ "value": d["accumulator"], "count": d["total_count"], "urls": urls }),
                )
            })
            .collect();
        reports::delete_items(ctx.id, Some(kind))?;
        reports::add_items(ctx.id, kind, &rows)?;
    }
    let res = page_of(
        "/v3/on_page/non_indexable",
        json!({ "id": id, "limit": 1000 }),
        ctx.ws,
    )
    .await?;
    let rows: Vec<(Option<String>, Value)> = arr(&res["items"])
        .iter()
        .map(|n| (None, json!({ "url": n["url"], "reason": n["reason"] })))
        .collect();
    reports::delete_items(ctx.id, Some("non_indexable"))?;
    reports::add_items(ctx.id, "non_indexable", &rows)?;
    let res = page_of(
        "/v3/on_page/redirect_chains",
        json!({ "id": id, "limit": 1000 }),
        ctx.ws,
    )
    .await?;
    let rows: Vec<(Option<String>, Value)> = arr(&res["items"])
        .iter()
        .map(|c| {
            let hops: Vec<Value> = arr(&c["chain"]).iter().map(|h| json!({ "from": h["from_url"], "to": h["to_url"], "status": h["redirect_code"] })).collect();
            (None, json!({ "loop": c["is_redirect_loop"], "hops": hops }))
        })
        .collect();
    reports::delete_items(ctx.id, Some("redirect"))?;
    reports::add_items(ctx.id, "redirect", &rows)?;
    Ok(())
}

/// Final collection once the crawl is finished: every page again (duplicate and orphan flags are only complete
/// at the end), then the other lists.
async fn collect(ctx: &reports::JobCtx, id: &str) -> Result<()> {
    reports::delete_items(ctx.id, Some("page"))?;
    let mut seen = std::collections::HashSet::new();
    let mut fetched = 0;
    sync_pages(ctx, id, &mut seen, &mut fetched).await?;
    sync_others(ctx, id).await?;
    ctx.log("Pages, links, duplicates, redirects and non-indexable URLs collected.");
    Ok(())
}

/// Group URLs into Instant Pages requests: at most 20 tasks, and at most 5 with the same host, per request.
pub fn batches(urls: &[String]) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = vec![];
    for u in urls {
        let host = url::Url::parse(u)
            .ok()
            .and_then(|x| x.host_str().map(str::to_string))
            .unwrap_or_default();
        let fits = |b: &Vec<String>| {
            b.len() < 20
                && b.iter()
                    .filter(|x| {
                        url::Url::parse(x)
                            .ok()
                            .and_then(|y| y.host_str().map(str::to_string))
                            .unwrap_or_default()
                            == host
                    })
                    .count()
                    < 5
        };
        match out.iter_mut().find(|b| fits(b)) {
            Some(b) => b.push(u.clone()),
            None => out.push(vec![u.clone()]),
        }
    }
    out
}

/// Import-URLs audit: each URL checked once with Instant Pages (no crawl), 8 requests at a time.
/// Resumable: URLs already stored as page items are skipped.
async fn list_job(ctx: reports::JobCtx) -> Result<Value> {
    use futures::stream::{self, StreamExt};
    let c = ctx.config.clone();
    let urls: Vec<String> = arr(&c["urls"])
        .iter()
        .filter_map(|u| u.as_str().map(str::to_string))
        .collect();
    let done: std::collections::HashSet<String> = reports::get_items(ctx.id, Some("page"))?
        .into_iter()
        .filter_map(|p| p["_key"].as_str().map(str::to_string))
        .collect();
    let todo: Vec<String> = urls
        .iter()
        .filter(|u| !done.contains(*u))
        .cloned()
        .collect();
    if done.is_empty() {
        ctx.log(&format!("Checking {} imported URLs.", urls.len()));
    }
    let js = c["js"] == json!(true);
    let mut checked = done.len() as i64;
    let mut failed = 0;
    let mut results = stream::iter(batches(&todo))
        .map(|b| {
            let tasks: Vec<Value> = b
                .iter()
                .map(|u| json!({ "url": u, "load_resources": true, "enable_javascript": js, "enable_browser_rendering": js }))
                .collect();
            let ws = ctx.ws;
            async move { (b, dfs::call("/v3/on_page/instant_pages", Some(json!(tasks)), &opts(ws).no_throw()).await) }
        })
        .buffer_unordered(8);
    while let Some((batch, res)) = results.next().await {
        if ctx.cancelled() {
            break;
        }
        let r = match res {
            Ok(r) => r,
            Err(e) => {
                failed += batch.len();
                ctx.log(&format!("{} URLs failed: {e}", batch.len()));
                continue;
            }
        };
        ctx.cost(r["cost"].as_f64().unwrap_or(0.0));
        let mut rows: Vec<(Option<String>, Value)> = vec![];
        for (i, t) in arr(&r["tasks"]).iter().enumerate() {
            let asked = batch.get(i).cloned().unwrap_or_default();
            let page = &t["result"][0]["items"][0];
            if page.is_object() {
                rows.push((Some(asked), page_row(page)));
            } else {
                failed += 1;
                ctx.log(&format!(
                    "{asked}: {}",
                    t["status_message"].as_str().unwrap_or("no data")
                ));
            }
        }
        checked += rows.len() as i64;
        reports::add_items(ctx.id, "page", &rows)?;
        ctx.progress(checked, Some(urls.len() as i64));
    }
    drop(results);
    let pages: Vec<Value> = reports::get_items(ctx.id, Some("page"))?;
    // Duplicate titles and descriptions across the imported pages.
    reports::delete_items(ctx.id, Some("dup_title"))?;
    reports::delete_items(ctx.id, Some("dup_desc"))?;
    let mut dup_pages: std::collections::HashMap<&str, std::collections::HashSet<String>> =
        Default::default();
    for (kind, field, key) in [
        ("dup_title", "title", "duplicate_title"),
        ("dup_desc", "description", "duplicate_description"),
    ] {
        let mut groups: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
        for p in &pages {
            if let Some(v) = p[field].as_str().filter(|v| !v.trim().is_empty()) {
                groups
                    .entry(v.trim().to_string())
                    .or_default()
                    .push(p["url"].clone());
            }
        }
        let rows: Vec<(Option<String>, Value)> = groups
            .into_iter()
            .filter(|(_, u)| u.len() > 1)
            .map(|(v, u)| {
                for x in &u {
                    dup_pages
                        .entry(key)
                        .or_default()
                        .insert(x.as_str().unwrap_or("").to_string());
                }
                (None, json!({ "value": v, "count": u.len(), "urls": u }))
            })
            .collect();
        reports::add_items(ctx.id, kind, &rows)?;
    }
    // A summary in the On-Page shape, so the same issue catalog and report view apply.
    let mut checks = serde_json::Map::new();
    let mut flags: std::collections::HashMap<&str, i64> = Default::default();
    for p in &pages {
        for k in arr(&p["issues"]).iter().filter_map(|k| k.as_str()) {
            if ISSUES
                .iter()
                .any(|(key, _, _, src)| *key == k && *src == "checks")
            {
                *checks.entry(k.to_string()).or_insert(json!(0)) =
                    json!(checks.get(k).and_then(|v| v.as_i64()).unwrap_or(0) + 1);
            } else {
                *flags
                    .entry(match k {
                        "broken_links" => "broken_links",
                        "broken_resources" => "broken_resources",
                        "duplicate_content" => "duplicate_content",
                        _ => "",
                    })
                    .or_default() += 1;
            }
        }
    }
    let scores: Vec<f64> = pages.iter().filter_map(|p| p["score"].as_f64()).collect();
    let avg = if scores.is_empty() {
        Value::Null
    } else {
        json!((scores.iter().sum::<f64>() / scores.len() as f64 * 100.0).round() / 100.0)
    };
    let res = json!({
        "crawl_progress": "finished",
        "crawl_status": { "pages_crawled": pages.len(), "max_crawl_pages": urls.len(), "pages_in_queue": 0 },
        "domain_info": { "name": c["target"], "checks": {} },
        "page_metrics": {
            "onpage_score": avg, "checks": checks,
            "duplicate_title": dup_pages.get("duplicate_title").map_or(0, |s| s.len()),
            "duplicate_description": dup_pages.get("duplicate_description").map_or(0, |s| s.len()),
            "broken_links": flags.get("broken_links").copied().unwrap_or(0),
            "broken_resources": flags.get("broken_resources").copied().unwrap_or(0),
            "duplicate_content": flags.get("duplicate_content").copied().unwrap_or(0),
        },
    });
    let mut summary = summary_of(&res, "");
    summary["failed"] = json!(failed);
    ctx.log(&format!(
        "Checked {} of {} URLs ({failed} without data).",
        pages.len(),
        urls.len()
    ));
    reports::update(ctx.id, &[("summary", summary.clone())])?;
    Ok(summary)
}

/// (key, label, severity, source): `checks` = page check counted in summary.page_metrics.checks,
/// `pm` = summary.page_metrics field, `site` = domain-level check where `false` is the problem.
pub const ISSUES: &[(&str, &str, &str, &str)] = &[
    ("broken_links", "Broken links", "error", "pm"),
    (
        "broken_resources",
        "Broken images, scripts or CSS",
        "error",
        "pm",
    ),
    ("is_4xx_code", "Pages returning 4xx", "error", "checks"),
    ("is_5xx_code", "Pages returning 5xx", "error", "checks"),
    ("duplicate_title", "Duplicate titles", "error", "pm"),
    (
        "duplicate_description",
        "Duplicate meta descriptions",
        "error",
        "pm",
    ),
    ("duplicate_content", "Duplicate content", "error", "pm"),
    ("no_title", "Missing title", "error", "checks"),
    (
        "canonical_to_broken",
        "Canonical points to a broken page",
        "error",
        "checks",
    ),
    ("redirect_loop", "Redirect loops", "error", "pm"),
    (
        "recursive_canonical",
        "Recursive canonical",
        "error",
        "checks",
    ),
    (
        "https_to_http_links",
        "HTTPS pages linking to HTTP",
        "error",
        "checks",
    ),
    (
        "size_greater_than_3mb",
        "Pages larger than 3 MB",
        "error",
        "checks",
    ),
    ("ssl", "No SSL certificate", "error", "site"),
    (
        "test_https_redirect",
        "HTTP does not redirect to HTTPS",
        "error",
        "site",
    ),
    (
        "no_description",
        "Missing meta description",
        "warning",
        "checks",
    ),
    ("no_h1_tag", "Missing H1", "warning", "checks"),
    (
        "title_too_long",
        "Title too long (over 65 characters)",
        "warning",
        "checks",
    ),
    (
        "title_too_short",
        "Title too short (under 30 characters)",
        "warning",
        "checks",
    ),
    ("redirect_chain", "Redirect chains", "warning", "checks"),
    (
        "canonical_to_redirect",
        "Canonical points to a redirect",
        "warning",
        "checks",
    ),
    (
        "has_links_to_redirects",
        "Links to redirecting pages",
        "warning",
        "checks",
    ),
    (
        "is_orphan_page",
        "Orphan pages (no internal links to them)",
        "warning",
        "checks",
    ),
    ("non_indexable", "Non-indexable pages", "warning", "pm"),
    (
        "low_character_count",
        "Thin content (under 1,024 characters)",
        "warning",
        "checks",
    ),
    (
        "low_content_rate",
        "Low text-to-HTML ratio",
        "warning",
        "checks",
    ),
    (
        "high_loading_time",
        "Slow pages (over 3 s to load)",
        "warning",
        "checks",
    ),
    (
        "high_waiting_time",
        "Slow server response (TTFB over 1.5 s)",
        "warning",
        "checks",
    ),
    (
        "no_image_alt",
        "Images without alt text",
        "warning",
        "checks",
    ),
    (
        "large_page_size",
        "Heavy pages (over 1 MB)",
        "warning",
        "checks",
    ),
    (
        "has_render_blocking_resources",
        "Render-blocking resources",
        "warning",
        "checks",
    ),
    (
        "duplicate_meta_tags",
        "Duplicate meta tags",
        "warning",
        "checks",
    ),
    (
        "duplicate_title_tag",
        "More than one title tag",
        "warning",
        "checks",
    ),
    (
        "has_meta_refresh_redirect",
        "Meta refresh redirects",
        "warning",
        "checks",
    ),
    ("canonical_chain", "Canonical chains", "warning", "checks"),
    (
        "irrelevant_title",
        "Title does not match the content",
        "warning",
        "checks",
    ),
    (
        "irrelevant_description",
        "Description does not match the content",
        "warning",
        "checks",
    ),
    (
        "low_readability_rate",
        "Hard to read (Flesch score under 15)",
        "warning",
        "checks",
    ),
    (
        "is_link_relation_conflict",
        "Same page linked as nofollow and follow",
        "warning",
        "checks",
    ),
    ("sitemap", "No XML sitemap found", "warning", "site"),
    ("robots_txt", "No robots.txt", "warning", "site"),
    (
        "test_page_not_found",
        "Missing pages do not return 404",
        "warning",
        "site",
    ),
    ("is_redirect", "Redirecting pages (3xx)", "notice", "checks"),
    (
        "no_image_title",
        "Images without a title attribute",
        "notice",
        "checks",
    ),
    ("no_favicon", "No favicon", "notice", "checks"),
    ("no_doctype", "No doctype", "notice", "checks"),
    (
        "no_encoding_meta_tag",
        "No charset declared",
        "notice",
        "checks",
    ),
    ("no_content_encoding", "No compression", "notice", "checks"),
    (
        "deprecated_html_tags",
        "Deprecated HTML tags",
        "notice",
        "checks",
    ),
    ("frame", "Frames or iframes", "notice", "checks"),
    ("flash", "Flash content", "notice", "checks"),
    (
        "lorem_ipsum",
        "Lorem ipsum placeholder text",
        "notice",
        "checks",
    ),
    ("is_http", "Pages served over HTTP", "notice", "checks"),
    (
        "test_www_redirect",
        "www and non-www both resolve",
        "notice",
        "site",
    ),
    ("http2", "No HTTP/2", "notice", "site"),
];

/// Issues found in an On-Page summary result, worst first.
pub fn issues_of(res: &Value) -> Vec<Value> {
    let pm = &res["page_metrics"];
    let site = &res["domain_info"]["checks"];
    let mut out: Vec<Value> = ISSUES
        .iter()
        .filter_map(|(key, label, sev, src)| {
            let count = match *src {
                "pm" => pm[*key].as_i64().unwrap_or(0),
                "checks" => pm["checks"][*key].as_i64().unwrap_or(0),
                _ => i64::from(site[*key] == json!(false)),
            };
            (count > 0).then(|| json!({ "key": key, "label": label, "severity": sev, "count": count, "site": *src == "site" }))
        })
        .collect();
    if res["domain_info"]["ssl_info"]["valid_certificate"] == json!(false) {
        out.insert(0, json!({ "key": "valid_certificate", "label": "Invalid SSL certificate", "severity": "error", "count": 1, "site": true }));
    }
    let rank = |s: &Value| match s.as_str() {
        Some("error") => 0,
        Some("warning") => 1,
        _ => 2,
    };
    out.sort_by_key(|i| (rank(&i["severity"]), -i["count"].as_i64().unwrap_or(0)));
    out
}

pub fn summary_of(res: &Value, task_id: &str) -> Value {
    let issues = issues_of(res);
    let count = |s: &str| issues.iter().filter(|i| i["severity"] == s).count();
    let di = &res["domain_info"];
    json!({
        "task_id": task_id,
        "crawl_progress": res["crawl_progress"],
        "crawl_status": res["crawl_status"],
        "score": res["page_metrics"]["onpage_score"],
        "domain": { "name": di["name"], "cms": di["cms"], "ip": di["ip"], "server": di["server"], "crawl_start": di["crawl_start"], "crawl_end": di["crawl_end"], "status": di["extended_crawl_status"], "ssl": di["ssl_info"], "total_pages": di["total_pages"] },
        "links": { "internal": res["page_metrics"]["links_internal"], "external": res["page_metrics"]["links_external"] },
        "errors": count("error"), "warnings": count("warning"), "notices": count("notice"),
        "issues": issues,
    })
}

/// Page-level issue keys: failing checks in the catalog plus the page's duplicate/broken flags.
fn page_issues(p: &Value) -> Vec<Value> {
    let mut keys: Vec<Value> = ISSUES
        .iter()
        .filter(|(k, _, _, src)| *src == "checks" && p["checks"][*k] == json!(true))
        .map(|(k, ..)| json!(k))
        .collect();
    for k in [
        "duplicate_title",
        "duplicate_description",
        "duplicate_content",
        "broken_links",
        "broken_resources",
    ] {
        if p[k] == json!(true) {
            keys.push(json!(k));
        }
    }
    keys
}

pub fn page_row(p: &Value) -> Value {
    let m = &p["meta"];
    json!({
        "url": p["url"], "status": p["status_code"], "score": p["onpage_score"], "depth": p["click_depth"],
        "title": m["title"], "description": m["description"], "h1": arr(&m["htags"]["h1"]).first().cloned().unwrap_or(Value::Null),
        "words": m["content"]["plain_text_word_count"], "inlinks": m["inbound_links_count"], "internal_links": m["internal_links_count"],
        "external_links": m["external_links_count"], "load_ms": p["page_timing"]["duration_time"], "size": p["size"],
        "canonical": m["canonical"], "issues": page_issues(p),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets() {
        assert_eq!(
            target_of("https://www.Example.com/").unwrap(),
            ("example.com".into(), None)
        );
        assert_eq!(
            target_of("example.com/blog").unwrap(),
            (
                "example.com".into(),
                Some("https://example.com/blog".into())
            )
        );
        assert!(target_of("  ").is_err());
    }

    #[test]
    fn imported_urls() {
        let text = "url\nhttps://a.com/x\nhttps://a.com/x\n<loc>https://a.com/y</loc>, http://b.com/z\nnot a url";
        assert_eq!(
            urls_of(text, 10),
            ["https://a.com/x", "https://a.com/y", "http://b.com/z"]
        );
        assert_eq!(urls_of(text, 1).len(), 1);
    }

    #[test]
    fn instant_pages_batches() {
        let urls: Vec<String> = (0..12)
            .map(|i| format!("https://a.com/{i}"))
            .chain((0..3).map(|i| format!("https://b.com/{i}")))
            .collect();
        let b = batches(&urls);
        assert!(b.iter().all(|x| x.len() <= 20));
        assert_eq!(b.iter().map(|x| x.len()).sum::<usize>(), 15);
        // no request holds more than 5 URLs of one host
        for x in &b {
            assert!(x.iter().filter(|u| u.contains("a.com")).count() <= 5);
        }
    }

    #[test]
    fn issues_from_summary() {
        let res = json!({
            "page_metrics": { "broken_links": 4, "duplicate_title": 0, "non_indexable": 2, "onpage_score": 88.5,
                "checks": { "no_title": 1, "no_h1_tag": 3, "is_redirect": 5, "title_too_long": 0 } },
            "domain_info": { "checks": { "sitemap": false, "ssl": true, "http2": true }, "ssl_info": { "valid_certificate": true } }
        });
        let found = issues_of(&res);
        let keys: Vec<&str> = found.iter().map(|i| i["key"].as_str().unwrap()).collect();
        assert_eq!(
            keys,
            [
                "broken_links",
                "no_title",
                "no_h1_tag",
                "non_indexable",
                "sitemap",
                "is_redirect"
            ]
        );
        let s = summary_of(&res, "t1");
        assert_eq!(
            (
                s["errors"].as_u64(),
                s["warnings"].as_u64(),
                s["notices"].as_u64()
            ),
            (Some(2), Some(3), Some(1))
        );
        assert_eq!(s["score"], json!(88.5));
    }

    #[test]
    fn page_rows_list_their_issues() {
        let p = json!({ "url": "https://a.com/x", "status_code": 200, "checks": { "no_h1_tag": true, "is_https": true, "no_title": false }, "duplicate_title": true,
            "meta": { "title": "X", "htags": { "h1": [] }, "content": { "plain_text_word_count": 120 } } });
        let r = page_row(&p);
        assert_eq!(r["issues"], json!(["no_h1_tag", "duplicate_title"]));
        assert_eq!(
            (r["title"].as_str(), r["words"].as_i64(), r["h1"].is_null()),
            (Some("X"), Some(120), true)
        );
    }
}
