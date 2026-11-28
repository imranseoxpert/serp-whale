//! Port of src/lib/tools/content.ts and the routes content-struct(+[id]), check-mentions,
//! metadata-optimizer(+[id]), nlp, sitemap-extractor, embeddings, proxy-text, wordpress/link, indexnow,
//! indexing-log.

use crate::api::{ApiResult, Req, ok};
use crate::js::{arr, or, str_or};
use crate::routes::core::id_of;
use crate::scrape::{fetch_page, parse_html};
use crate::serp::{self};
use crate::tools::keywords::slice16;
use crate::tools::serp_tools::{embed_cached, serp_opts};
use crate::{ai, db, dfs, reports, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use base64::Engine as _;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use regex::Regex;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

pub fn router() -> Router {
    Router::new()
        .route("/api/content-struct", post(struct_route))
        .route("/api/content-struct/{id}", post(struct_action))
        .route("/api/check-mentions", post(mentions_route))
        .route("/api/metadata-optimizer", post(meta_route))
        .route("/api/metadata-optimizer/{id}", post(meta_action))
        .route("/api/nlp", post(nlp_route))
        .route("/api/sitemap-extractor", post(sitemap_route))
        .route(
            "/api/embeddings",
            get(emb_get).post(emb_post).delete(emb_delete),
        )
        .route("/api/proxy-text", get(proxy_text))
        .route("/api/wordpress/link", post(wp_link))
        .route("/api/indexnow", post(indexnow))
        .route("/api/indexing-log", get(indexing_log))
}

/// `encodeURIComponent`
pub const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

pub fn encode_uri_component(s: &str) -> String {
    utf8_percent_encode(s, URI_COMPONENT).to_string()
}

/// `decodeURIComponent`, failing on malformed escapes like the original.
pub fn decode_uri_component(s: &str) -> Result<String> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && !(i + 2 < b.len()
                && b.get(i + 1).is_some_and(u8::is_ascii_hexdigit)
                && b.get(i + 2).is_some_and(u8::is_ascii_hexdigit))
        {
            bail!("URI malformed");
        }
        i += 1;
    }
    percent_encoding::percent_decode_str(s)
        .decode_utf8()
        .map(|c| c.into_owned())
        .map_err(|_| anyhow!("URI malformed"))
}

fn name_or(c: &Value, default: String) -> String {
    if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        default
    }
}

fn rest_of(it: &Value) -> Map<String, Value> {
    let mut m = it.as_object().cloned().unwrap_or_default();
    m.shift_remove("_id");
    m.shift_remove("_key");
    m
}

/// `{ ...rest, images: images.length }` without html/links (field order as in the original).
fn page_summary(p: &Value) -> Value {
    let mut m = p.as_object().cloned().unwrap_or_default();
    let images = arr(&m.get("images").cloned().unwrap_or(Value::Null)).len();
    m.shift_remove("html");
    m.shift_remove("links");
    m.shift_remove("images");
    m.insert("images".into(), json!(images));
    Value::Object(m)
}

/* ---------------- content structure ---------------- */

pub fn start_content_struct(ws: i64, c: Value) -> Result<i64> {
    let keywords: Vec<String> = arr(&c["keywords"]).iter().map(crate::js::string).collect();
    let default = format!(
        "{}{}",
        keywords
            .first()
            .cloned()
            .unwrap_or_else(|| "undefined".into()),
        if keywords.len() > 1 {
            format!(" +{}", keywords.len() - 1)
        } else {
            String::new()
        }
    );
    let id = reports::create(
        ws,
        "content-struct",
        &name_or(&c, default),
        &c,
        keywords.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let top = crate::js::number(&c["top"]);
        let depth = (top + 10.0).min(100.0) as i64;
        let opts = serp_opts(&c, depth, "content-struct", Some(86400));
        let ex: Vec<String> = arr(&c["exclude"])
            .iter()
            .map(|e| util::domain_of(&crate::js::string(e)))
            .collect();
        let mut done = 0;
        for kw in &keywords {
            if ctx.cancelled() {
                break;
            }
            let s = serp::fetch(kw, &opts).await?;
            ctx.cost(s.cost);
            let take = if top.is_finite() && top > 0.0 {
                top as usize
            } else {
                0
            };
            let urls: Vec<(i64, String, Option<String>, Option<String>)> = s
                .organic()
                .filter(|o| o.url.as_ref().is_some_and(|u| !u.is_empty()))
                .filter(|o| {
                    !ex.iter().any(|e| {
                        o.domain.as_deref() == Some(e.as_str())
                            || o.domain
                                .as_ref()
                                .is_some_and(|d| d.ends_with(&format!(".{e}")))
                    })
                })
                .take(take)
                .map(|o| {
                    (
                        o.position,
                        o.url.clone().unwrap_or_default(),
                        o.domain.clone(),
                        o.title.clone(),
                    )
                })
                .collect();
            let comps: Vec<Value> = util::p_map(urls, 5, |(pos, url, domain, title), _| async move {
                let p = fetch_page(&url, false, None).await;
                json!({ "position": pos, "url": url, "domain": domain, "title": title, "page": page_summary(&p) })
            })
            .await;
            let ok_n = comps
                .iter()
                .filter(|x| x["page"]["error"].is_null())
                .count();
            let group = or(&c["group"], &json!("")).clone();
            let paa: Vec<Value> = s.paa.iter().map(|p| p["question"].clone()).collect();
            reports::upsert_item(
                id,
                "keyword",
                kw,
                &json!({ "keyword": kw, "group": group, "features": s.features, "competitors": comps, "paa": paa, "outline": [], "meta": {} }),
            )?;
            done += 1;
            ctx.progress(done, None);
            ctx.log(&format!("{kw}: scraped {ok_n}/{} pages", comps.len()));
        }
        Ok(json!({ "keywords": done }))
    });
    Ok(id)
}

fn keyword_item(id: i64, keyword: &Value) -> Result<Value> {
    reports::get_items(id, Some("keyword"))?
        .into_iter()
        .find(|k| &k["keyword"] == keyword)
        .ok_or_else(|| anyhow!("Keyword not found"))
}

pub fn manual_html(id: i64, keyword: &Value, url: &str, html: &str) -> Result<Value> {
    let item = keyword_item(id, keyword)?;
    let page = page_summary(&parse_html(url, html));
    let comps: Vec<Value> = arr(&item["competitors"])
        .iter()
        .map(|c| {
            if c["url"] == url {
                let mut c = c.clone();
                c["page"] = page.clone();
                c
            } else {
                c.clone()
            }
        })
        .collect();
    let mut data = rest_of(&item);
    data.insert("competitors".into(), Value::Array(comps));
    reports::upsert_item(
        id,
        "keyword",
        &str_or(&item["_key"], ""),
        &Value::Object(data),
    )?;
    Ok(json!({ "ok": true }))
}

pub fn save_outline(id: i64, keyword: &Value, outline: Value, meta: Value) -> Result<Value> {
    let item = keyword_item(id, keyword)?;
    let mut data = rest_of(&item);
    data.insert("outline".into(), outline);
    data.insert("meta".into(), meta);
    reports::upsert_item(
        id,
        "keyword",
        &str_or(&item["_key"], ""),
        &Value::Object(data),
    )?;
    Ok(json!({ "ok": true }))
}

pub async fn generate_outline(
    id: i64,
    keyword: &Value,
    model: Option<&str>,
    instructions: Option<&str>,
) -> Result<Value> {
    let item = keyword_item(id, keyword)?;
    let comp = arr(&item["competitors"])
        .iter()
        .filter(|c| !util::truthy(&c["page"]["error"]))
        .map(|c| {
            let heads: Vec<String> = arr(&c["page"]["headings"])
                .iter()
                .map(|h| {
                    let lv = crate::js::number(&h["level"]).max(1.0) as usize;
                    format!(
                        "{}H{} {}",
                        "  ".repeat(lv - 1),
                        crate::js::string(&h["level"]),
                        str_or(&h["text"], "")
                    )
                })
                .collect();
            format!(
                "URL: {}\nTitle: {}\nMeta: {}\nHeadings:\n{}",
                str_or(&c["url"], ""),
                str_or(&c["page"]["title"], "undefined"),
                str_or(&c["page"]["description"], "undefined"),
                heads.join("\n")
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let paa: Vec<String> = arr(&item["paa"]).iter().map(crate::js::string).collect();
    let ins = instructions.unwrap_or("Create a comprehensive, non-duplicative hierarchical outline that covers everything competitors cover plus gaps they miss.");
    let prompt = format!(
        "You are an SEO content strategist. Target keyword: \"{}\".\n\nTop-ranking competitor structures:\n{}\n\nPeople Also Ask: {}\n\n{ins}\n\nReturn JSON: {{\"meta_title\": \"...\", \"meta_description\": \"...\", \"outline\": [{{\"level\": 1, \"text\": \"...\"}}, {{\"level\": 2, \"text\": \"...\"}}]}} with 15–40 headings.",
        str_or(keyword, "undefined"),
        slice16(&comp, 60000),
        paa.join(" | ")
    );
    let out = ai::complete(ai::Ask {
        prompt: &prompt,
        model,
        json: true,
        max_tokens: Some(4000),
        ..Default::default()
    })
    .await?;
    let jr = ai::parse_json_loose(&out)?;
    let mut meta = Map::new();
    crate::js::put(&mut meta, "meta_title", jr.get("meta_title").cloned());
    crate::js::put(
        &mut meta,
        "meta_description",
        jr.get("meta_description").cloned(),
    );
    save_outline(
        id,
        keyword,
        or(&jr["outline"], &json!([])).clone(),
        Value::Object(meta),
    )?;
    Ok(jr)
}

async fn struct_route(r: Req) -> ApiResult {
    let keywords = util::parse_lines(&r.b_nn("keywords", ""));
    if keywords.is_empty() {
        return Err(anyhow!("Enter at least one keyword").into());
    }
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    c.insert("keywords".into(), json!(keywords));
    c.insert(
        "exclude".into(),
        json!(util::parse_lines(&r.b_nn("exclude", ""))),
    );
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert("top".into(), db::num(r.b_num("top", 20.0).min(30.0)));
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    c.insert("method".into(), or(r.b("method"), &json!("dfs")).clone());
    ok(json!({ "id": start_content_struct(r.ws, Value::Object(c))? }))
}

async fn struct_action(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    match r.b_str("action") {
        Some("generate") => ok(generate_outline(
            id,
            r.b("keyword"),
            r.b_str("model"),
            r.b_str("instructions"),
        )
        .await?),
        Some("save") => ok(save_outline(
            id,
            r.b("keyword"),
            or(r.b("outline"), &json!([])).clone(),
            or(r.b("meta"), &json!({})).clone(),
        )?),
        Some("manual_html") => ok(manual_html(
            id,
            r.b("keyword"),
            &str_or(r.b("url"), "undefined"),
            &str_or(r.b("html"), ""),
        )?),
        _ => Err(anyhow!("Unknown action").into()),
    }
}

/* ---------------- check mentions ---------------- */

pub fn start_check_mentions(ws: i64, c: Value) -> Result<i64> {
    let pairs: Vec<Value> = arr(&c["pairs"]).to_vec();
    let id = reports::create(
        ws,
        "check-mentions",
        &name_or(&c, format!("{} URL/keyword checks", pairs.len())),
        &c,
        pairs.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let cache: Arc<Mutex<HashMap<String, Value>>> = Arc::default();
        let done = Arc::new(AtomicUsize::new(0));
        let results: Vec<Result<()>> = util::p_map(pairs, 5, |p, _| {
            let (ctx, cache, done) = (&ctx, cache.clone(), done.clone());
            async move {
                if ctx.cancelled() {
                    return Ok(());
                }
                let url = str_or(&p["url"], "");
                let cached = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&url).cloned();
                let page = match cached {
                    Some(pg) => pg,
                    None => fetch_page(&url, false, None).await,
                };
                cache.lock().unwrap_or_else(|e| e.into_inner()).insert(url.clone(), page.clone());
                let keyword = str_or(&p["keyword"], "");
                let kw = keyword.to_lowercase();
                let has = |s: &Value| str_or(s, "").to_lowercase().contains(&kw);
                let text = str_or(&page["text"], "");
                let body_count = text.to_lowercase().matches(kw.as_str()).count();
                let heads = arr(&page["headings"]);
                let wc = crate::js::number(&page["wordCount"]);
                let words = crate::tools::keywords::split_ws_len(&kw) as f64;
                let density = if wc != 0.0 { crate::js::fixed_num(body_count as f64 * words / wc * 100.0, 2) } else { json!(0) };
                let row = json!({
                    "url": url, "keyword": keyword, "status": page["status"], "error": page["error"], "title": has(&page["title"]), "title_text": page["title"],
                    "description": has(&page["description"]), "h1": arr(&page["h1"]).iter().any(has),
                    "h1_text": arr(&page["h1"]).iter().map(crate::js::string).collect::<Vec<_>>().join(" | "),
                    "h2": heads.iter().filter(|h| h["level"] == 2).any(|h| has(&h["text"])),
                    "h3plus": heads.iter().filter(|h| crate::js::number(&h["level"]) >= 3.0).any(|h| has(&h["text"])),
                    "body": text.to_lowercase().contains(&kw), "body_count": body_count, "alt": arr(&page["images"]).iter().any(|i| has(&i["alt"])),
                    "url_slug": decode_uri_component(&url)?.to_lowercase().contains(&kw), "word_count": page["wordCount"], "density": density,
                });
                reports::upsert_item(ctx.id, "row", &format!("{url}::{keyword}"), &row)?;
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
                Ok(())
            }
        })
        .await;
        results.into_iter().collect::<Result<Vec<()>>>()?;
        Ok(json!({ "checked": done.load(Ordering::Relaxed) }))
    });
    Ok(id)
}

async fn mentions_route(r: Req) -> ApiResult {
    let pairs: Vec<Value> = arr(r.b("pairs"))
        .iter()
        .filter(|p| util::truthy(&p["url"]) && util::truthy(&p["keyword"]))
        .cloned()
        .collect();
    if pairs.is_empty() {
        return Err(anyhow!("Add URL + keyword pairs").into());
    }
    let mut c = Map::new();
    crate::js::put(&mut c, "name", r.body.get("name").cloned());
    c.insert("pairs".into(), json!(pairs));
    ok(json!({ "id": start_check_mentions(r.ws, Value::Object(c))? }))
}

/* ---------------- metadata optimizer ---------------- */

pub fn start_metadata_optimizer(ws: i64, c: Value) -> Result<i64> {
    let urls: Vec<String> = arr(&c["urls"]).iter().map(crate::js::string).collect();
    let id = reports::create(
        ws,
        "metadata-optimizer",
        &name_or(&c, format!("{} pages · metadata", urls.len())),
        &c,
        urls.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let workers = (if c["workers"].is_null() {
            3.0
        } else {
            crate::js::number(&c["workers"])
        })
        .clamp(1.0, 8.0) as usize;
        let done = Arc::new(AtomicUsize::new(0));
        util::p_map(urls, workers, |url, _| {
            let (ctx, c, done) = (&ctx, &c, done.clone());
            async move {
                if ctx.cancelled() {
                    return;
                }
                let page = fetch_page(&url, false, None).await;
                let title = str_or(&page["title"], "");
                let desc = str_or(&page["description"], "");
                let h1 = arr(&page["h1"]).first().map(crate::js::string).unwrap_or_default();
                let kw = c["keywords"].get(&url).cloned().unwrap_or(Value::Null);
                let mut row = json!({
                    "url": url, "status": page["status"], "error": page["error"], "keyword": or(&kw, &json!("")),
                    "current": { "title": title, "description": desc, "h1": h1 },
                    "lengths": { "title": title.encode_utf16().count(), "description": desc.encode_utf16().count() },
                });
                if page["error"].is_null() {
                    let heads: Vec<String> = arr(&page["headings"]).iter().take(15).map(|h| str_or(&h["text"], "")).collect();
                    let brand = c["brand"].as_str().map(str::to_string).unwrap_or_else(|| settings::get("brand_name", ""));
                    let ins = c["instructions"].as_str().unwrap_or("Title 50–60 characters with the keyword near the front; meta description 140–155 characters with a clear benefit and call to action; H1 that matches intent and differs from the title. Natural language, no clickbait, no quotes.");
                    let prompt = format!(
                        "Rewrite SEO metadata for this page.\nURL: {url}\nTarget keyword: {}\nBrand: {brand}\nCurrent title: {title}\nCurrent description: {desc}\nCurrent H1: {h1}\nHeadings: {}\nContent excerpt: {}\n\n{ins}\nReturn JSON {{\"title\":\"...\",\"description\":\"...\",\"h1\":\"...\",\"rationale\":\"...\"}}.",
                        str_or(&kw, "(infer from content)"),
                        heads.join(" | "),
                        slice16(&str_or(&page["text"], ""), 2500)
                    );
                    let res = async { ai::parse_json_loose(&ai::complete(ai::Ask { prompt: &prompt, model: c["model"].as_str(), json: true, max_tokens: Some(600), ..Default::default() }).await?) }.await;
                    match res {
                        Ok(p) => row["proposed"] = p,
                        Err(e) => row["error"] = json!(e.to_string()),
                    }
                }
                let _ = reports::upsert_item(ctx.id, "row", &url, &row);
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
            }
        })
        .await;
        Ok(json!({ "pages": done.load(Ordering::Relaxed) }))
    });
    Ok(id)
}

async fn meta_route(r: Req) -> ApiResult {
    if arr(r.b("urls")).is_empty() {
        return Err(anyhow!("Add at least one URL").into());
    }
    ok(json!({ "id": start_metadata_optimizer(r.ws, r.body.clone())? }))
}

fn wp_creds() -> Result<(String, String)> {
    let site = settings::get_or_empty("wp_url")
        .trim_end_matches('/')
        .to_string();
    let (user, pass) = (
        settings::get_or_empty("wp_user"),
        settings::get_or_empty("wp_app_password"),
    );
    if site.is_empty() || user.is_empty() || pass.is_empty() {
        bail!("WordPress integration not configured (Settings → WordPress)");
    }
    Ok((
        site,
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"))
        ),
    ))
}

fn last_path_segment(u: &str) -> Result<String> {
    let p = url::Url::parse(u).map_err(|_| anyhow!("Invalid URL"))?;
    Ok(p.path()
        .strip_suffix('/')
        .unwrap_or(p.path())
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string())
}

/// Apply title/description (Yoast / Rank Math meta) and H1 to WordPress through the REST API.
pub async fn apply_to_wordpress(
    url: &str,
    title: &Value,
    description: &Value,
    h1: &Value,
) -> Result<Value> {
    let (site, auth) = wp_creds()?;
    let slug = last_path_segment(url)?;
    let want = url.trim_end_matches('/').to_string();
    let find = |kind: &'static str| {
        let (site, auth, slug, want) = (site.clone(), auth.clone(), slug.clone(), want.clone());
        async move {
            let r = dfs::http()
                .get(format!(
                    "{site}/wp-json/wp/v2/{kind}?slug={}&_fields=id,title,link",
                    encode_uri_component(&slug)
                ))
                .header("Authorization", auth)
                .send()
                .await
                .ok()?;
            if !r.status().is_success() {
                return None;
            }
            let list: Vec<Value> = r.json().await.ok()?;
            list.into_iter()
                .find(|p| p["link"].as_str().unwrap_or("").trim_end_matches('/') == want)
        }
    };
    let post = match find("posts").await {
        Some(p) => Some(p),
        None => find("pages").await,
    };
    let Some(post) = post else {
        bail!("No WordPress post/page found for {url}")
    };
    let kind = if find("posts").await.is_some() {
        "posts"
    } else {
        "pages"
    };
    let mut body = json!({ "meta": {} });
    if util::truthy(h1) {
        body["title"] = h1.clone();
    }
    if util::truthy(title) {
        body["meta"]["_yoast_wpseo_title"] = title.clone();
        body["meta"]["rank_math_title"] = title.clone();
    }
    if util::truthy(description) {
        body["meta"]["_yoast_wpseo_metadesc"] = description.clone();
        body["meta"]["rank_math_description"] = description.clone();
    }
    let r = dfs::http()
        .post(format!(
            "{site}/wp-json/wp/v2/{kind}/{}",
            crate::js::string(&post["id"])
        ))
        .header("Authorization", auth)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await?;
    if !r.status().is_success() {
        let s = r.status().as_u16();
        bail!(
            "WordPress returned {s}: {}",
            r.text()
                .await
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect::<String>()
        );
    }
    Ok(json!({ "ok": true, "id": post["id"] }))
}

async fn meta_action(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let Some(item) = reports::get_items(id, Some("row"))?
        .into_iter()
        .find(|x| &x["url"] == r.b("url"))
    else {
        return Err(anyhow!("Row not found").into());
    };
    let key = str_or(&item["_key"], "");
    let mut data = rest_of(&item);
    let url = str_or(r.b("url"), "");
    match r.b_str("action") {
        Some("edit") => {
            let mut proposed = data
                .get("proposed")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            for k in ["title", "description", "h1"] {
                match r.body.get(k) {
                    Some(v) => {
                        proposed.insert(k.into(), v.clone());
                    }
                    None => {
                        proposed.shift_remove(k);
                    }
                }
            }
            data.insert("proposed".into(), Value::Object(proposed));
            reports::upsert_item(id, "row", &key, &Value::Object(data))?;
            ok(json!({ "ok": true }))
        }
        Some("apply") => {
            let res = apply_to_wordpress(&url, r.b("title"), r.b("description"), r.b("h1")).await?;
            let prev = data.get("current").cloned();
            data.insert(
                "applied".into(),
                json!(
                    chrono::Utc::now()
                        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
                        .to_string()
                ),
            );
            crate::js::put(&mut data, "previous", prev);
            reports::upsert_item(id, "row", &key, &Value::Object(data))?;
            ok(res)
        }
        Some("revert") => {
            let Some(prev) = data.get("previous").filter(|v| !v.is_null()).cloned() else {
                return Err(anyhow!("Nothing to revert").into());
            };
            let res =
                apply_to_wordpress(&url, &prev["title"], &prev["description"], &prev["h1"]).await?;
            data.insert("applied".into(), Value::Null);
            reports::upsert_item(id, "row", &key, &Value::Object(data))?;
            ok(res)
        }
        _ => Err(anyhow!("Unknown action").into()),
    }
}

/* ---------------- NLP ---------------- */

const STOP: &str = "the a an and or of to in on for with by from at as is are was were be been it its this that these those we you they he she i our your their his her not no yes but if then than so such can will would should could may might do does did have has had about into over under more most less least very also just only new one two three first last";

fn fixed(x: f64, d: usize) -> Value {
    crate::js::fixed_num(x, d)
}

fn builtin_nlp(text: &str) -> Value {
    static CAPS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?-u:\b)([A-Z][A-Za-z0-9_'&-]+(?:[ \t]+[A-Z][A-Za-z0-9_'&-]+){0,3})(?-u:\b)")
            .unwrap()
    });
    static NON_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}'-]").unwrap());
    let stop: std::collections::HashSet<&str> = STOP.split(' ').collect();
    let mut caps: Vec<(String, usize)> = Vec::new();
    for m in CAPS.captures_iter(text) {
        let mut parts: Vec<&str> = m[1].split_whitespace().collect();
        while parts
            .first()
            .is_some_and(|p| stop.contains(p.to_lowercase().as_str()))
        {
            parts.remove(0);
        }
        while parts
            .last()
            .is_some_and(|p| stop.contains(p.to_lowercase().as_str()))
        {
            parts.pop();
        }
        let k = parts.join(" ");
        if k.is_empty() || k.encode_utf16().count() < 2 {
            continue;
        }
        match caps.iter_mut().find(|(n, _)| *n == k) {
            Some(e) => e.1 += 1,
            None => caps.push((k, 1)),
        }
    }
    let lw: Vec<String> = text
        .split_whitespace()
        .map(|w| NON_WORD.replace_all(&w.to_lowercase(), "").into_owned())
        .filter(|w| !w.is_empty())
        .collect();
    let mut grams: Vec<(String, usize)> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for n in 1..=3 {
        for i in 0..lw.len().saturating_sub(n - 1) {
            let g = &lw[i..i + n];
            if stop.contains(g[0].as_str()) || stop.contains(g[n - 1].as_str()) {
                continue;
            }
            let k = g.join(" ");
            match index.get(&k) {
                Some(&ix) => grams[ix].1 += 1,
                None => {
                    index.insert(k.clone(), grams.len());
                    grams.push((k, 1));
                }
            }
        }
    }
    let total = lw.len().max(1) as f64;
    let min = if total < 400.0 { 1 } else { 2 };
    let mut entities: Vec<(String, usize)> = caps.into_iter().filter(|(_, c)| *c >= min).collect();
    entities.sort_by_key(|x| std::cmp::Reverse(x.1));
    let entities: Vec<Value> = entities.into_iter().take(60).map(|(name, count)| json!({ "name": name, "type": "PROPER_NOUN", "salience": fixed(count as f64 / total * 10.0, 4), "count": count })).collect();
    let mut topics: Vec<(String, f64)> = grams
        .into_iter()
        .filter(|(k, c)| *c >= 3 && k.encode_utf16().count() > 3)
        .map(|(label, c)| {
            let words = label.split(' ').count() as f64;
            let s: f64 = crate::js::to_fixed(c as f64 / total * words, 4)
                .parse()
                .unwrap_or(0.0);
            (label, s)
        })
        .collect();
    topics.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let topics: Vec<Value> = topics
        .into_iter()
        .take(40)
        .map(|(label, score)| json!({ "label": label, "score": db::num(score) }))
        .collect();
    json!({ "provider": "builtin", "entities": entities, "topics": topics, "sentiment": null })
}

/// Entities keyed by name with max salience, as TextRazor/Dandelion are folded in the original.
fn fold_entities(list: Vec<(String, String, f64, Option<Value>)>) -> Vec<Value> {
    let mut out: Vec<(String, String, f64, usize, Option<Value>)> = Vec::new();
    for (k, t, s, w) in list {
        match out.iter_mut().find(|e| e.0 == k) {
            Some(e) => {
                e.3 += 1;
                e.2 = e.2.max(s);
            }
            None => out.push((k, t, s.max(0.0), 1, w)),
        }
    }
    out.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter()
        .map(|(name, t, s, c, w)| {
            let mut m = Map::new();
            m.insert("name".into(), json!(name));
            m.insert("type".into(), json!(t));
            m.insert("salience".into(), db::num(s));
            m.insert("count".into(), json!(c));
            crate::js::put(&mut m, "wikipedia", w.filter(|v| !v.is_null()));
            Value::Object(m)
        })
        .collect()
}

pub async fn analyze_text(
    text: &str,
    provider: Option<&str>,
    language: Option<&str>,
) -> Result<Value> {
    let has = |k: &str| !settings::get_or_empty(k).is_empty();
    let provider = provider.map(str::to_string).unwrap_or_else(|| {
        if has("google_nlp_key") {
            "google"
        } else if has("textrazor_key") {
            "textrazor"
        } else if has("dandelion_key") {
            "dandelion"
        } else {
            "builtin"
        }
        .to_string()
    });
    let text = slice16(text, 100000);
    match provider.as_str() {
        "google" => {
            let key = settings::get_or_empty("google_nlp_key");
            if key.is_empty() {
                bail!("Google NLP key missing");
            }
            let mut doc = json!({ "type": "PLAIN_TEXT", "content": text });
            if let Some(l) = language {
                doc["language"] = json!(l);
            }
            let body = json!({ "document": doc, "features": { "extractEntities": true, "extractDocumentSentiment": true, "classifyText": crate::tools::keywords::split_ws_len(&text) > 20 }, "encodingType": "UTF8" });
            let r = dfs::http()
                .post(format!(
                    "https://language.googleapis.com/v1/documents:annotateText?key={key}"
                ))
                .header("content-type", "application/json")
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
                        .unwrap_or("Google NLP error")
                );
            }
            let entities: Vec<Value> = arr(&jr["entities"])
                .iter()
                .map(|e| {
                    let mut m = Map::new();
                    m.insert(
                        "name".into(),
                        json!(crate::js::string(or(&e["name"], &json!("undefined")))),
                    );
                    m.insert(
                        "type".into(),
                        json!(crate::js::string(or(&e["type"], &json!("undefined")))),
                    );
                    m.insert("salience".into(), crate::js::num_or(&e["salience"], 0.0));
                    m.insert("count".into(), json!(arr(&e["mentions"]).len()));
                    crate::js::put(
                        &mut m,
                        "wikipedia",
                        e["metadata"].get("wikipedia_url").cloned(),
                    );
                    Value::Object(m)
                })
                .collect();
            let topics: Vec<Value> = arr(&jr["categories"])
                .iter()
                .map(|c| json!({ "label": c["name"], "score": c["confidence"] }))
                .collect();
            let mut out = json!({ "provider": provider, "entities": entities, "topics": topics, "sentiment": or(&jr["documentSentiment"], &Value::Null) });
            if let Some(l) = jr.get("language") {
                out["language"] = l.clone();
            }
            Ok(out)
        }
        "textrazor" => {
            let key = settings::get_or_empty("textrazor_key");
            if key.is_empty() {
                bail!("TextRazor key missing");
            }
            let mut form = vec![
                ("text", text.clone()),
                ("extractors", "entities,topics".to_string()),
            ];
            if let Some(l) = language.filter(|s| !s.is_empty()) {
                form.push(("languageOverride", l.to_string()));
            }
            let r = dfs::http()
                .post("https://api.textrazor.com/")
                .header("x-textrazor-key", key)
                .form(&form)
                .send()
                .await?;
            let okk = r.status().is_success();
            let jr: Value = r.json().await?;
            if !okk || util::truthy(&jr["error"]) {
                bail!("{}", str_or(&jr["error"], "TextRazor error"));
            }
            let list = arr(&jr["response"]["entities"])
                .iter()
                .map(|e| {
                    let k = crate::js::string(or(&e["entityId"], &e["matchedText"]));
                    let t = arr(&e["type"])
                        .first()
                        .map(crate::js::string)
                        .unwrap_or_else(|| "Thing".into());
                    (
                        k,
                        t,
                        crate::js::number(or(&e["relevanceScore"], &json!(0))),
                        e.get("wikiLink").cloned(),
                    )
                })
                .collect();
            let topics: Vec<Value> = arr(&jr["response"]["topics"])
                .iter()
                .take(30)
                .map(|t| json!({ "label": t["label"], "score": t["score"] }))
                .collect();
            let mut out =
                json!({ "provider": provider, "entities": fold_entities(list), "topics": topics });
            if let Some(l) = jr["response"].get("language") {
                out["language"] = l.clone();
            }
            Ok(out)
        }
        "dandelion" => {
            let token = settings::get_or_empty("dandelion_key");
            if token.is_empty() {
                bail!("Dandelion token missing");
            }
            let mut form = vec![
                ("token", token),
                ("text", slice16(&text, 30000)),
                ("include", "types,categories".to_string()),
            ];
            if let Some(l) = language.filter(|s| !s.is_empty()) {
                form.push(("lang", l.to_string()));
            }
            let r = dfs::http()
                .post("https://api.dandelion.eu/datatxt/nex/v1/")
                .form(&form)
                .send()
                .await?;
            let okk = r.status().is_success();
            let jr: Value = r.json().await?;
            if !okk {
                bail!("{}", jr["message"].as_str().unwrap_or("Dandelion error"));
            }
            let anns = arr(&jr["annotations"]);
            let list = anns
                .iter()
                .map(|a| {
                    let k = crate::js::string(or(&a["title"], &a["spot"]));
                    let first = arr(&a["types"])
                        .first()
                        .map(crate::js::string)
                        .unwrap_or_else(|| "Thing".into());
                    let t = first.rsplit('/').next().unwrap_or("Thing").to_string();
                    (
                        k,
                        t,
                        crate::js::number(or(&a["confidence"], &json!(0))),
                        a.get("uri").cloned(),
                    )
                })
                .collect();
            let mut topics: Vec<(String, usize)> = Vec::new();
            for a in anns {
                for c in arr(&a["categories"]) {
                    let c = crate::js::string(c);
                    match topics.iter_mut().find(|t| t.0 == c) {
                        Some(t) => t.1 += 1,
                        None => topics.push((c, 1)),
                    }
                }
            }
            topics.sort_by_key(|x| std::cmp::Reverse(x.1));
            let topics: Vec<Value> = topics
                .into_iter()
                .take(30)
                .map(|(label, score)| json!({ "label": label, "score": score }))
                .collect();
            let mut out =
                json!({ "provider": provider, "entities": fold_entities(list), "topics": topics });
            if let Some(l) = jr.get("lang") {
                out["language"] = l.clone();
            }
            Ok(out)
        }
        _ => Ok(builtin_nlp(&text)),
    }
}

/// `text.split(/(?<=[.!?])\s+/)`
fn split_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() && cur.ends_with(['.', '!', '?']) {
            while chars.peek().is_some_and(|n| n.is_whitespace()) {
                chars.next();
            }
            out.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
    }
    out.push(cur);
    out
}

async fn nlp_route(r: Req) -> ApiResult {
    let (text, title) = if util::truthy(r.b("url")) {
        let p = fetch_page(&crate::js::string(r.b("url")), false, None).await;
        if util::truthy(&p["error"]) {
            return Err(anyhow!("{}", crate::js::string(&p["error"])).into());
        }
        (
            format!(
                "{}. {}. {}",
                str_or(&p["title"], ""),
                str_or(&p["description"], ""),
                str_or(&p["text"], "")
            ),
            p["title"].clone(),
        )
    } else if util::truthy(r.b("html")) {
        let p = parse_html("https://example.com/", &crate::js::string(r.b("html")));
        (
            format!("{}. {}", str_or(&p["title"], ""), str_or(&p["text"], "")),
            p["title"].clone(),
        )
    } else {
        (str_or(r.b("text"), ""), json!(""))
    };
    if text.trim().is_empty() {
        return Err(anyhow!("No text to analyze").into());
    }
    let mut res = analyze_text(&text, r.b_str("provider"), r.b_str("language")).await?;
    let names: Vec<String> = arr(&res["entities"])
        .iter()
        .map(|e| str_or(&e["name"], ""))
        .collect();
    let sentences: Vec<Value> = split_sentences(&text)
        .into_iter()
        .take(400)
        .map(|s| {
            let ls = s.to_lowercase();
            let ents: Vec<&String> = names
                .iter()
                .filter(|n| ls.contains(&n.to_lowercase()))
                .take(8)
                .collect();
            json!({ "text": s, "entities": ents })
        })
        .collect();
    res["title"] = title;
    res["words"] = json!(crate::tools::keywords::split_ws_len(&text));
    res["sentences"] = json!(sentences);
    ok(res)
}

/* ---------------- sitemap extractor ---------------- */

#[derive(Default)]
struct Feed {
    root: String,
    /// Each record: child name → text (and `link@href` for Atom).
    records: Vec<HashMap<String, String>>,
}

/// Read a sitemap / RSS / Atom document into flat records of the fields the extractor uses.
fn read_feed(xml: &str) -> Feed {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut feed = Feed::default();
    let mut stack: Vec<String> = Vec::new();
    let mut cur: Option<HashMap<String, String>> = None;
    let mut text = String::new();
    let record_tags = ["url", "sitemap", "item", "entry"];
    let local = |n: &str| n.to_string();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local(e.name().as_ref());
                if stack.is_empty() {
                    feed.root = name.clone();
                }
                if record_tags.contains(&name.as_str()) && cur.is_none() {
                    cur = Some(HashMap::new());
                }
                if name == "link"
                    && let Some(rec) = cur.as_mut()
                    && let Some(h) = e.attributes().flatten().find(|a| a.key.as_ref() == "href")
                {
                    rec.entry("link@href".into()).or_insert_with(|| {
                        h.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .map(|v| v.into_owned())
                            .unwrap_or_else(|_| h.value.to_string())
                    });
                }
                stack.push(name);
                text.clear();
            }
            Ok(Event::Empty(e)) => {
                let name = local(e.name().as_ref());
                if name == "link"
                    && let Some(rec) = cur.as_mut()
                    && let Some(h) = e.attributes().flatten().find(|a| a.key.as_ref() == "href")
                {
                    rec.entry("link@href".into()).or_insert_with(|| {
                        h.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .map(|v| v.into_owned())
                            .unwrap_or_else(|_| h.value.to_string())
                    });
                }
            }
            Ok(Event::Text(t)) => text.push_str(&t.xml10_content()),
            Ok(Event::CData(t)) => text.push_str(&t.xml10_content()),
            Ok(Event::GeneralRef(r)) => {
                let name = r.into_inner().into_owned();
                let ch = match name.as_str() {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    n if n.starts_with("#x") => u32::from_str_radix(&n[2..], 16)
                        .ok()
                        .and_then(char::from_u32),
                    n if n.starts_with('#') => n[1..].parse().ok().and_then(char::from_u32),
                    _ => None,
                };
                match ch {
                    Some(c) => text.push(c),
                    None => text.push_str(&format!("&{name};")),
                }
            }
            Ok(Event::End(_)) => {
                let name = stack.pop().unwrap_or_default();
                if record_tags.contains(&name.as_str())
                    && cur.is_some()
                    && stack.iter().all(|s| !record_tags.contains(&s.as_str()))
                {
                    if let Some(rec) = cur.take() {
                        feed.records.push(rec);
                    }
                } else if let Some(rec) = cur.as_mut() {
                    let parent_is_record = stack
                        .last()
                        .is_some_and(|p| record_tags.contains(&p.as_str()));
                    if parent_is_record {
                        rec.entry(name).or_insert_with(|| text.trim().to_string());
                    }
                }
                text.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    feed
}

async fn fetch_body(u: &str) -> Result<String> {
    let r = dfs::http()
        .get(u)
        .header(
            "user-agent",
            "Mozilla/5.0 (compatible; SERPWhale/1.0; +https://localhost)",
        )
        .header("accept", "application/xml,text/xml,text/html,*/*")
        .timeout(Duration::from_secs(60))
        .send()
        .await?;
    if !r.status().is_success() {
        bail!("HTTP {}", r.status().as_u16());
    }
    let gz = u.ends_with(".gz")
        || r.headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|c| c.contains("gzip"));
    let bytes = r.bytes().await?;
    if gz && bytes.starts_with(&[0x1f, 0x8b]) {
        use std::io::Read;
        let mut s = String::new();
        flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut s)?;
        return Ok(s);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub async fn extract_sitemap(
    url: &str,
    follow_index: bool,
    max_urls: Option<usize>,
) -> Result<Value> {
    static KIND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)<(urlset|sitemapindex|rss|feed)").unwrap());
    let max = max_urls.unwrap_or(200000);
    let mut out: Vec<Value> = Vec::new();
    let (mut sitemaps, mut errors) = (Vec::<String>::new(), Vec::<String>::new());
    let mut seen = std::collections::HashSet::new();
    let mut kind = "xml".to_string();
    let mut stack: Vec<(String, usize)> = vec![(url.to_string(), 0)];
    while let Some((u, depth)) = stack.pop() {
        if seen.contains(&u) || depth > 5 || out.len() >= max {
            continue;
        }
        seen.insert(u.clone());
        let body = match fetch_body(&u).await {
            Ok(b) => b,
            Err(e) => {
                errors.push(format!("{u}: {e}"));
                continue;
            }
        };
        let t = body.trim();
        let head: String = t.chars().take(2000).collect();
        if t.starts_with('<') && KIND.is_match(&head) {
            let f = read_feed(t);
            match f.root.as_str() {
                "sitemapindex" => {
                    kind = "index".into();
                    sitemaps.push(u.clone());
                    let locs: Vec<String> = f
                        .records
                        .iter()
                        .map(|r| {
                            r.get("loc")
                                .cloned()
                                .unwrap_or_else(|| "undefined".into())
                                .trim()
                                .to_string()
                        })
                        .collect();
                    if follow_index {
                        // depth-first in document order, like the original's sequential awaits
                        for l in locs.into_iter().rev() {
                            stack.push((l, depth + 1));
                        }
                    } else {
                        for l in locs {
                            out.push(json!({ "loc": l, "source": u }));
                        }
                    }
                    continue;
                }
                "urlset" => {
                    for r in &f.records {
                        if out.len() >= max {
                            break;
                        }
                        let mut m = Map::new();
                        m.insert(
                            "loc".into(),
                            json!(
                                r.get("loc")
                                    .cloned()
                                    .unwrap_or_else(|| "undefined".into())
                                    .trim()
                            ),
                        );
                        crate::js::put(
                            &mut m,
                            "lastmod",
                            r.get("lastmod").filter(|s| !s.is_empty()).map(|s| json!(s)),
                        );
                        m.insert("source".into(), json!(u));
                        out.push(Value::Object(m));
                    }
                    continue;
                }
                "rss" => {
                    kind = "rss".into();
                    for r in &f.records {
                        let mut m = Map::new();
                        m.insert(
                            "loc".into(),
                            json!(
                                r.get("link")
                                    .cloned()
                                    .unwrap_or_else(|| "undefined".into())
                                    .trim()
                            ),
                        );
                        crate::js::put(&mut m, "lastmod", r.get("pubDate").map(|s| json!(s)));
                        m.insert("source".into(), json!(u));
                        out.push(Value::Object(m));
                    }
                    continue;
                }
                "feed" => {
                    kind = "atom".into();
                    for r in &f.records {
                        if let Some(h) = r.get("link@href").filter(|s| !s.is_empty()) {
                            let mut m = Map::new();
                            m.insert("loc".into(), json!(h));
                            crate::js::put(&mut m, "lastmod", r.get("updated").map(|s| json!(s)));
                            m.insert("source".into(), json!(u));
                            out.push(Value::Object(m));
                        }
                    }
                    continue;
                }
                _ => {}
            }
        }
        kind = "html".into();
        let Ok(base) = url::Url::parse(&u) else {
            continue;
        };
        let doc = scraper::Html::parse_document(t);
        let sel = scraper::Selector::parse("a[href]").expect("static selector");
        for a in doc.select(&sel) {
            if let Ok(h) = base.join(a.value().attr("href").unwrap_or(""))
                && h.host_str() == base.host_str()
                && h.port() == base.port()
                && !seen.contains(h.as_str())
                && out.len() < max
            {
                let href = h.to_string();
                out.push(json!({ "loc": href.split('#').next().unwrap_or(""), "source": u }));
            }
        }
    }
    let mut uniq: Vec<Value> = Vec::new();
    let mut have = std::collections::HashSet::new();
    for r in out {
        if have.insert(str_or(&r["loc"], "")) {
            uniq.push(r);
        }
    }
    Ok(json!({ "urls": uniq, "sitemaps": sitemaps, "type": kind, "errors": errors }))
}

async fn sitemap_route(r: Req) -> ApiResult {
    let u = r.b_or("url", "");
    if u.is_empty() {
        return Err(anyhow!("Sitemap URL required").into());
    }
    let full = if u.starts_with("http") {
        u
    } else {
        format!("https://{u}")
    };
    let follow = r.b("followIndex") != &json!(false);
    let max = r
        .body
        .get("maxUrls")
        .filter(|v| !v.is_null())
        .map(|v| crate::js::number(v).max(0.0) as usize);
    ok(extract_sitemap(&full, follow, max).await?)
}

/* ---------------- embeddings ---------------- */

pub async fn semantic_search(
    ws: i64,
    query: &str,
    namespace: Option<&str>,
    limit: usize,
) -> Result<Value> {
    let (vectors, model) = ai::embed(&[query.to_string()], None).await?;
    let q = vectors.into_iter().next().unwrap_or_default();
    let rows: Vec<(i64, String, String, Vec<u8>, Option<String>)> = {
        let c = db::conn();
        let sql = format!(
            "SELECT id, namespace, text, vector, meta FROM embeddings WHERE workspace_id=? AND model=? {}",
            if namespace.is_some() {
                "AND namespace=?"
            } else {
                ""
            }
        );
        let mut st = c.prepare(&sql)?;
        let map =
            |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));

        match namespace {
            Some(ns) => st
                .query_map(params![ws, model, ns], map)?
                .collect::<std::result::Result<Vec<_>, _>>()?,
            None => st
                .query_map(params![ws, model], map)?
                .collect::<std::result::Result<Vec<_>, _>>()?,
        }
    };
    let mut out: Vec<(f64, Value)> = rows
        .into_iter()
        .map(|(id, ns, text, blob, meta)| {
            let v: Vec<f64> = blob.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f64).collect();
            let sim: f64 = crate::js::to_fixed(ai::cosine(&q, &v), 4).parse().unwrap_or(0.0);
            (sim, json!({ "id": id, "namespace": ns, "text": text, "meta": meta, "similarity": db::num(sim) }))
        })
        .collect();
    out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(Value::Array(
        out.into_iter().take(limit).map(|x| x.1).collect(),
    ))
}

async fn emb_get(r: Req) -> ApiResult {
    if let Some(q) = r.q("q").filter(|s| !s.is_empty()) {
        return ok(semantic_search(r.ws, q, r.q("namespace").filter(|s| !s.is_empty()), 50).await?);
    }
    let ns = db::all(
        "SELECT namespace, model, COUNT(*) count, MAX(created_at) updated FROM embeddings WHERE workspace_id=? GROUP BY namespace, model ORDER BY namespace",
        params![r.ws],
    )?;
    let total = db::int(
        "SELECT COUNT(*) c FROM embeddings WHERE workspace_id=?",
        params![r.ws],
    )?;
    ok(json!({ "namespaces": ns, "total": total }))
}

async fn emb_post(r: Req) -> ApiResult {
    let mut texts: Vec<String> = Vec::new();
    for t in arr(r.b("texts")) {
        let t = crate::js::string(t).trim().to_string();
        if !t.is_empty() && !texts.contains(&t) {
            texts.push(t);
        }
    }
    if texts.is_empty() {
        return Err(anyhow!("No texts").into());
    }
    let model = r.b_str("model").filter(|s| !s.is_empty());
    let vecs = embed_cached(r.ws, &texts, model).await?;
    let ns = r.b_str("namespace").unwrap_or("");
    if !ns.is_empty() && ns != "keywords" {
        let m = model
            .map(str::to_string)
            .unwrap_or_else(|| settings::get("embedding_model", "openai:text-embedding-3-small"));
        db::tx(|t| {
            let mut st = t.prepare_cached("INSERT OR REPLACE INTO embeddings (workspace_id, namespace, text, vector, model) VALUES (?,?,?,?,?)")?;
            for text in &texts {
                if let Some(v) = vecs.get(text) {
                    let blob: Vec<u8> = v.iter().flat_map(|x| (*x as f32).to_le_bytes()).collect();
                    st.execute(params![r.ws, ns, text, blob, m])?;
                }
            }
            Ok(())
        })?;
    }
    ok(json!({ "embedded": texts.len() }))
}

async fn emb_delete(r: Req) -> ApiResult {
    match r.q("namespace").filter(|s| !s.is_empty()) {
        Some(ns) => db::run(
            "DELETE FROM embeddings WHERE workspace_id=? AND namespace=?",
            params![r.ws, ns],
        )?,
        None => db::run("DELETE FROM embeddings WHERE workspace_id=?", params![r.ws])?,
    };
    ok(json!({ "ok": true }))
}

/* ---------------- misc: proxy-text, WordPress links, IndexNow, indexing log ---------------- */

async fn proxy_text(r: Req) -> axum::response::Response {
    let u = r.q_or("url", "").to_string();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return (StatusCode::BAD_REQUEST, "bad url").into_response();
    }
    let res = async {
        let resp = dfs::http()
            .get(&u)
            .header("user-agent", "Mozilla/5.0 SERPWhale")
            .timeout(Duration::from_secs(15))
            .send()
            .await?;
        resp.text().await
    }
    .await;
    match res {
        Ok(t) => (
            [(
                axum::http::header::CONTENT_TYPE,
                "text/plain; charset=utf-8",
            )],
            t,
        )
            .into_response(),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            format!("TypeError: fetch failed ({e})"),
        )
            .into_response(),
    }
}

async fn wp_link(r: Req) -> ApiResult {
    let (site, auth) = wp_creds()?;
    let source = str_or(r.b("source"), "undefined");
    let slug = last_path_segment(&source)?;
    let mut found: Option<(String, Value)> = None;
    for t in ["posts", "pages"] {
        let resp = dfs::http()
            .get(format!(
                "{site}/wp-json/wp/v2/{t}?slug={}&context=edit",
                encode_uri_component(&slug)
            ))
            .header("Authorization", &auth)
            .send()
            .await?;
        if resp.status().is_success() {
            let list: Vec<Value> = resp.json().await.unwrap_or_default();
            if let Some(p) = list.into_iter().next() {
                found = Some((t.to_string(), p));
                break;
            }
        }
    }
    let Some((kind, post)) = found else {
        return Err(anyhow!("Source post not found in WordPress").into());
    };
    let content = post["content"]["raw"]
        .as_str()
        .or(post["content"]["rendered"].as_str())
        .unwrap_or("")
        .to_string();
    let (target, anchor, sentence) = (
        str_or(r.b("target"), "undefined"),
        str_or(r.b("anchor"), "undefined"),
        str_or(r.b("sentence"), "undefined"),
    );
    let link = format!("<a href=\"{target}\">{anchor}</a>");
    let revert = util::truthy(r.b("revert"));
    let updated = if revert {
        if !content.contains(&link) {
            return Err(anyhow!("Link not found to undo").into());
        }
        content.replacen(&link, &anchor, 1)
    } else {
        let re = fancy_regex::Regex::new(&format!(
            r"(?i)(?<![A-Za-z0-9_>])({})(?![A-Za-z0-9_<])",
            fancy_regex::escape(&anchor)
        ))
        .map_err(|e| anyhow!("{e}"))?;
        let rep = |s: &str| -> Option<String> {
            let m = re.captures(s).ok()??;
            let g = m.get(1)?;
            Some(format!(
                "{}<a href=\"{target}\">{}</a>{}",
                &s[..g.start()],
                g.as_str(),
                &s[g.end()..]
            ))
        };
        match content.find(&slice16(&sentence, 60)) {
            Some(idx) => {
                let (head, tail) = content.split_at(idx);
                match rep(tail) {
                    Some(t) => format!("{head}{t}"),
                    None => return Err(anyhow!("Anchor text not found in the sentence").into()),
                }
            }
            None => match rep(&content) {
                Some(t) => t,
                None => return Err(anyhow!("Anchor text not found in post content").into()),
            },
        }
    };
    let resp = dfs::http()
        .post(format!(
            "{site}/wp-json/wp/v2/{kind}/{}",
            crate::js::string(&post["id"])
        ))
        .header("Authorization", &auth)
        .header("content-type", "application/json")
        .body(json!({ "content": updated }).to_string())
        .send()
        .await?;
    if !resp.status().is_success() {
        let s = resp.status().as_u16();
        return Err(anyhow!(
            "WordPress {s}: {}",
            resp.text()
                .await
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect::<String>()
        )
        .into());
    }
    ok(json!({ "ok": true, "id": post["id"], "reverted": revert }))
}

async fn indexnow(r: Req) -> ApiResult {
    let key = if util::truthy(r.b("key")) {
        crate::js::string(r.b("key"))
    } else {
        settings::get_or_empty("indexnow_key")
    };
    if key.is_empty() {
        return Err(anyhow!("IndexNow key missing (Settings → Indexing)").into());
    }
    let urls: Vec<String> = arr(r.b("urls"))
        .iter()
        .map(|u| crate::js::string(u).trim().to_string())
        .filter(|u| !u.is_empty())
        .collect();
    if urls.is_empty() {
        return Err(anyhow!("No URLs").into());
    }
    let host = if util::truthy(r.b("host")) {
        crate::js::string(r.b("host"))
    } else {
        let p = url::Url::parse(&urls[0]).map_err(|_| anyhow!("Invalid URL"))?;
        match p.port() {
            Some(port) => format!("{}:{port}", p.host_str().unwrap_or("")),
            None => p.host_str().unwrap_or("").to_string(),
        }
    };
    let engines: Vec<String> = if arr(r.b("engines")).is_empty() {
        vec!["api.indexnow.org".into()]
    } else {
        arr(r.b("engines")).iter().map(crate::js::string).collect()
    };
    let key_location = format!("https://{host}/{key}.txt");
    let mut results = Vec::new();
    for e in &engines {
        let body = json!({ "host": host, "key": key, "keyLocation": key_location, "urlList": urls.iter().take(10000).collect::<Vec<_>>() });
        match dfs::http()
            .post(format!("https://{e}/indexnow"))
            .header("content-type", "application/json; charset=utf-8")
            .body(body.to_string())
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let t = resp.text().await.unwrap_or_default();
                results.push(json!({ "engine": e, "status": status, "body": slice16(&t, 200) }));
                let state = if status < 300 { "ok" } else { "error" };
                for u in &urls {
                    db::run(
                        "INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)",
                        params![
                            r.ws,
                            e,
                            u,
                            "indexnow",
                            state,
                            format!("{status} {}", slice16(&t, 100))
                        ],
                    )?;
                }
            }
            Err(err) => results.push(json!({ "engine": e, "status": 0, "body": err.to_string() })),
        }
    }
    ok(json!({ "results": results, "keyLocation": key_location }))
}

async fn indexing_log(r: Req) -> ApiResult {
    let rows = if r.q("provider") == Some("google") {
        db::all(
            "SELECT * FROM indexing_log WHERE workspace_id=? AND provider='google' ORDER BY id DESC LIMIT 500",
            params![r.ws],
        )?
    } else {
        db::all(
            "SELECT * FROM indexing_log WHERE workspace_id=? ORDER BY id DESC LIMIT 500",
            params![r.ws],
        )?
    };
    ok(json!(rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn helpers() {
        assert_eq!(
            split_sentences("Hi there. How are you?  Fine"),
            vec!["Hi there.", "How are you?", "Fine"]
        );
        assert!(decode_uri_component("https://a.com/%zz").is_err());
        assert_eq!(decode_uri_component("a%20b").unwrap(), "a b");
        assert_eq!(encode_uri_component("a b/(c)"), "a%20b%2F(c)");
        let f = read_feed(
            "<?xml version=\"1.0\"?><urlset xmlns=\"x\"><url><loc> https://a.com/?a=1&amp;b=2 </loc><lastmod>2024-01-01</lastmod><image:image><image:loc>i</image:loc></image:image></url></urlset>",
        );
        assert_eq!(f.root, "urlset");
        assert_eq!(f.records[0]["loc"], "https://a.com/?a=1&b=2");
        assert_eq!(f.records[0]["lastmod"], "2024-01-01");
        let n = builtin_nlp(
            "Apple Inc makes the iPhone. Apple Inc is big. The Big Apple loves Apple Inc.",
        );
        assert_eq!(n["entities"][0]["name"], "Apple Inc");
        assert_eq!(n["entities"][0]["count"], 3);
    }
}
