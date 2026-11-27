//! Port of src/lib/serp.ts: normalize DataForSEO organic SERPs, resolve Google redirect links,
//! UULE, and the best-effort HTML scrape (own IP / proxies).

use crate::js::{arr, opt_str, or, str_or};
use crate::util::domain_of;
use crate::{dfs, settings};
use anyhow::{Result, bail};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;
use std::time::Duration;

static GOTO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u)^https?://(www\.)?google\.[a-z.]+/(goto|url|aclk)\?").unwrap()
});
static BREAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(https?://[^\s›]+)").unwrap());
static SITE_SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*·\s*|\u{00a0}").unwrap());
static GOOGLE_DOM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(www\.)?google\.").unwrap());

pub fn is_goto(u: &str) -> bool {
    GOTO.is_match(u)
}

#[derive(Clone, Debug, Default)]
pub struct SerpItem {
    pub kind: String,
    pub position: i64,
    pub rank_group: i64,
    pub url: Option<String>,
    pub domain: Option<String>,
    pub title: Option<String>,
    /// `None` = key absent (JS undefined); `Some(Null)` = null.
    pub description: Option<Value>,
    pub breadcrumb: Option<Value>,
    pub pixels_top: Option<Value>,
}

impl SerpItem {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("type".into(), json!(self.kind));
        m.insert("position".into(), json!(self.position));
        m.insert("rank_group".into(), json!(self.rank_group));
        m.insert("url".into(), json!(self.url));
        m.insert("domain".into(), json!(self.domain));
        m.insert("title".into(), json!(self.title));
        crate::js::put(&mut m, "description", self.description.clone());
        crate::js::put(&mut m, "breadcrumb", self.breadcrumb.clone());
        crate::js::put(&mut m, "pixels_top", self.pixels_top.clone());
        Value::Object(m)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Ad {
    pub position: i64,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub description: String,
    pub block: String,
}

#[derive(Clone, Debug, Default)]
pub struct Serp {
    pub keyword: String,
    pub check_url: Option<Value>,
    pub datetime: Option<Value>,
    pub se_results_count: Option<Value>,
    pub items: Vec<SerpItem>,
    pub features: Vec<String>,
    /// Indexes into `items` (the original shares the objects between both lists).
    pub organic_idx: Vec<usize>,
    pub paa: Vec<Value>,
    pub local_pack: Vec<Value>,
    pub ads: Vec<Ad>,
    pub ai_overview: Value,
    pub cost: f64,
}

impl Serp {
    pub fn empty(keyword: &str, cost: f64) -> Self {
        Serp {
            keyword: keyword.to_string(),
            ai_overview: Value::Null,
            cost,
            ..Default::default()
        }
    }
    pub fn organic(&self) -> impl Iterator<Item = &SerpItem> {
        self.organic_idx.iter().map(|i| &self.items[*i])
    }
    pub fn organic_len(&self) -> usize {
        self.organic_idx.len()
    }
    pub fn ads_json(&self) -> Vec<Value> {
        self.ads
            .iter()
            .map(|a| json!({ "position": a.position, "title": a.title, "url": a.url, "domain": a.domain, "description": a.description, "block": a.block }))
            .collect()
    }
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("keyword".into(), json!(self.keyword));
        crate::js::put(&mut m, "check_url", self.check_url.clone());
        crate::js::put(&mut m, "datetime", self.datetime.clone());
        crate::js::put(&mut m, "se_results_count", self.se_results_count.clone());
        m.insert(
            "items".into(),
            Value::Array(self.items.iter().map(|i| i.to_json()).collect()),
        );
        m.insert("features".into(), json!(self.features));
        m.insert(
            "organic".into(),
            Value::Array(self.organic().map(|i| i.to_json()).collect()),
        );
        m.insert("paa".into(), Value::Array(self.paa.clone()));
        m.insert("local_pack".into(), Value::Array(self.local_pack.clone()));
        m.insert("ads".into(), Value::Array(self.ads_json()));
        m.insert("ai_overview".into(), self.ai_overview.clone());
        m.insert("cost".into(), crate::db::num(self.cost));
        Value::Object(m)
    }
}

const KNOWN_SITES: &[(&str, &str)] = &[
    ("youtube", "youtube.com"),
    ("instagram", "instagram.com"),
    ("facebook", "facebook.com"),
    ("tiktok", "tiktok.com"),
    ("reddit", "reddit.com"),
    ("pinterest", "pinterest.com"),
    ("linkedin", "linkedin.com"),
    ("x (formerly twitter)", "x.com"),
    ("quora", "quora.com"),
    ("amazon", "amazon.com"),
    ("wikipedia", "wikipedia.org"),
];

/// Recover the real domain when DataForSEO returns a google.com/goto redirect link.
pub fn guess_domain(it: &Value) -> Option<String> {
    let url = it["url"].as_str().filter(|s| !s.is_empty());
    let dom = it["domain"].as_str();
    if let Some(u) = url
        && !is_goto(u)
    {
        return Some(dom.map(str::to_string).unwrap_or_else(|| domain_of(u)));
    }
    let bc = str_or(&it["breadcrumb"], "");
    if let Some(m) = BREAD.captures(&bc) {
        return Some(domain_of(&m[1]));
    }
    let site_full = str_or(&it["website_name"], "");
    let site = SITE_SPLIT
        .split(&site_full)
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if let Some((_, d)) = KNOWN_SITES.iter().find(|(k, _)| *k == site) {
        return Some((*d).to_string());
    }
    match dom {
        Some(d) if !d.is_empty() && !GOOGLE_DOM.is_match(d) => Some(d.to_string()),
        _ => None,
    }
}

/// Drop `srsltid` and re-serialize the query, like `URLSearchParams.delete`.
fn clean_url(u: &str) -> String {
    match url::Url::parse(u) {
        Ok(mut x) => {
            if x.query().is_some() {
                let pairs: Vec<(String, String)> = x
                    .query_pairs()
                    .filter(|(k, _)| k != "srsltid")
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();
                if pairs.is_empty() {
                    x.set_query(None);
                } else {
                    x.query_pairs_mut().clear().extend_pairs(pairs);
                }
            }
            x.to_string()
        }
        Err(_) => u.to_string(),
    }
}

const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

fn no_redirect_client() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            // INFALLIBLE: fixed options.
            .expect("client")
    })
}

async fn follow(start: &str) -> Option<String> {
    let mut u = Some(start.to_string());
    for _ in 0..3 {
        let Some(cur) = u.clone().filter(|s| is_goto(s)) else {
            break;
        };
        let full = if cur.starts_with("http") {
            cur
        } else {
            format!("https://www.google.com{cur}")
        };
        let r = no_redirect_client()
            .get(&full)
            .header("user-agent", UA)
            .send()
            .await
            .ok()?;
        u = r
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
    }
    u.filter(|s| !is_goto(s) && (s.starts_with("http://") || s.starts_with("https://")))
}

/// Follow google.com/goto redirect links (up to three hops) to get real result URLs.
pub async fn resolve_google_urls(mut serp: Serp) -> Serp {
    let item_targets: Vec<(usize, String)> = serp
        .items
        .iter()
        .enumerate()
        .filter_map(|(i, it)| it.url.clone().filter(|u| is_goto(u)).map(|u| (i, u)))
        .collect();
    let ad_targets: Vec<(usize, String)> = serp
        .ads
        .iter()
        .enumerate()
        .filter(|(_, a)| is_goto(&a.url))
        .map(|(i, a)| (i, a.url.clone()))
        .collect();
    if item_targets.is_empty() && ad_targets.is_empty() {
        return serp;
    }
    let items = futures::future::join_all(
        item_targets
            .into_iter()
            .map(|(i, u)| async move { (i, follow(&u).await) }),
    )
    .await;
    let ads = futures::future::join_all(
        ad_targets
            .into_iter()
            .map(|(i, u)| async move { (i, follow(&u).await) }),
    )
    .await;
    for (i, r) in items {
        if let Some(u) = r {
            serp.items[i].url = Some(clean_url(&u));
            serp.items[i].domain = Some(domain_of(&u));
        }
    }
    for (i, r) in ads {
        if let Some(u) = r {
            serp.ads[i].url = clean_url(&u);
            serp.ads[i].domain = domain_of(&u);
        }
    }
    serp
}

fn int_of(v: &Value) -> i64 {
    let n = crate::js::number(or(v, &json!(0)));
    if n.is_finite() { n as i64 } else { 0 }
}

fn place(m: &Value) -> Value {
    json!({
        "position": int_of(&m["rank_group"]),
        "title": str_or(&m["title"], ""),
        "domain": opt_str(&m["domain"]),
        "rating": m["rating"]["value"].clone(),
    })
}

/// Normalize a DataForSEO organic SERP result into a compact shape.
pub fn normalize(result: &Value, cost: f64) -> Serp {
    let mut features: Vec<String> = Vec::new();
    for t in arr(&result["item_types"]) {
        let s = str_or(t, "");
        if !features.contains(&s) {
            features.push(s);
        }
    }
    let present = |k: &str| result.get(k).cloned();
    let mut out = Serp {
        keyword: str_or(&result["keyword"], ""),
        check_url: present("check_url"),
        datetime: present("datetime"),
        se_results_count: present("se_results_count"),
        features,
        ai_overview: Value::Null,
        cost,
        ..Default::default()
    };
    for it in arr(&result["items"]) {
        let kind = crate::js::string(&it["type"]);
        let base = SerpItem {
            kind: kind.clone(),
            position: int_of(&it["rank_absolute"]),
            rank_group: int_of(&it["rank_group"]),
            url: opt_str(&it["url"]),
            domain: guess_domain(it),
            title: opt_str(&it["title"]),
            description: Some(it["description"].clone()),
            breadcrumb: Some(it["breadcrumb"].clone()),
            pixels_top: Some(it["rectangle"]["y"].clone()),
        };
        out.items.push(base);
        if kind == "organic" || kind == "featured_snippet" {
            out.organic_idx.push(out.items.len() - 1);
        }
        match kind.as_str() {
            "people_also_ask" => {
                for q in arr(&it["items"]) {
                    let e = arr(&q["expanded_element"])
                        .first()
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let refs: Vec<Value> = if !e["references"].is_null() {
                        arr(&e["references"]).to_vec()
                    } else {
                        arr(&e["items"])
                            .iter()
                            .flat_map(|x| arr(&x["references"]).to_vec())
                            .collect()
                    };
                    let rf = refs
                        .iter()
                        .find(|r| crate::util::truthy(&r["url"]))
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let url = or(&e["url"], &rf["url"]).clone();
                    let domain = if !e["domain"].is_null() {
                        e["domain"].clone()
                    } else if !rf["domain"].is_null() {
                        rf["domain"].clone()
                    } else if crate::util::truthy(&url) {
                        json!(domain_of(&crate::js::string(&url)))
                    } else {
                        Value::Null
                    };
                    let title = or(or(&e["title"], &rf["title"]), &rf["source"]).clone();
                    out.paa.push(json!({ "question": str_or(&q["title"], ""), "url": url, "domain": domain, "title": title }));
                }
            }
            "local_pack" => out.local_pack.push(place(it)),
            "map" => {
                for m in arr(&it["items"]) {
                    out.local_pack.push(place(m));
                }
            }
            "paid" => out.ads.push(Ad {
                position: int_of(&it["rank_group"]),
                title: str_or(&it["title"], ""),
                url: str_or(&it["url"], ""),
                domain: guess_domain(it).unwrap_or_default(),
                description: str_or(&it["description"], ""),
                block: if out.organic_idx.is_empty() {
                    "top".into()
                } else {
                    "bottom".into()
                },
            }),
            "ai_overview" => {
                let mut refs = Vec::new();
                let mut collect = |a: &Value| {
                    for r in arr(a) {
                        if crate::util::truthy(&r["url"]) {
                            let u = crate::js::string(&r["url"]);
                            let mut m = Map::new();
                            m.insert("url".into(), json!(u));
                            m.insert(
                                "domain".into(),
                                json!(if r["domain"].is_null() {
                                    domain_of(&u)
                                } else {
                                    crate::js::string(&r["domain"])
                                }),
                            );
                            if !r["title"].is_null() {
                                m.insert("title".into(), r["title"].clone());
                            }
                            refs.push(Value::Object(m));
                        }
                    }
                };
                collect(&it["references"]);
                for sub in arr(&it["items"]) {
                    collect(&sub["references"]);
                }
                out.ai_overview = json!({ "markdown": str_or(or(&it["markdown"], &it["text"]), ""), "references": refs });
            }
            _ => {}
        }
    }
    out
}

#[derive(Clone, Debug, Default)]
pub struct SerpOptions {
    pub location_code: Option<i64>,
    pub location_name: Option<String>,
    pub location_coordinate: Option<String>,
    pub language_code: Option<String>,
    pub device: Option<String>,
    pub depth: Option<i64>,
    pub paa_depth: Option<i64>,
    pub calculate_rectangles: bool,
    pub se_domain: Option<String>,
    pub tool: Option<String>,
    pub cache_sec: Option<i64>,
    /// "dfs" (default), "own_ip" or "proxies".
    pub method: Option<String>,
    pub engine: Option<String>,
    pub load_async_ai_overview: bool,
    pub delay_sec: Option<f64>,
}

/// Fetch a SERP live (DataForSEO) or via own IP / proxies.
pub async fn fetch(keyword: &str, o: &SerpOptions) -> Result<Serp> {
    if o.method.as_deref().unwrap_or("dfs") != "dfs" {
        return scrape_google_html(keyword, o).await;
    }
    let engine = o.engine.as_deref().unwrap_or("google");
    let mut task = Map::new();
    task.insert("keyword".into(), json!(keyword));
    task.insert(
        "language_code".into(),
        json!(o.language_code.as_deref().unwrap_or("en")),
    );
    task.insert(
        "device".into(),
        json!(o.device.as_deref().unwrap_or("desktop")),
    );
    task.insert("depth".into(), json!(o.depth.unwrap_or(100).min(700)));
    if let Some(c) = o.location_coordinate.as_ref().filter(|s| !s.is_empty()) {
        task.insert("location_coordinate".into(), json!(c));
    } else if o.location_name.as_ref().is_some_and(|s| !s.is_empty())
        && o.location_code.unwrap_or(0) == 0
    {
        task.insert("location_name".into(), json!(o.location_name));
    } else {
        task.insert(
            "location_code".into(),
            json!(o.location_code.filter(|c| *c != 0).unwrap_or(2840)),
        );
    }
    if let Some(d) = o.se_domain.as_ref().filter(|s| !s.is_empty()) {
        task.insert("se_domain".into(), json!(d));
    }
    if let Some(p) = o.paa_depth.filter(|p| *p != 0) {
        task.insert("people_also_ask_click_depth".into(), json!(p.min(4)));
    }
    if o.calculate_rectangles {
        task.insert("calculate_rectangles".into(), json!(true));
    }
    if o.load_async_ai_overview {
        task.insert("load_async_ai_overview".into(), json!(true));
    }
    let mut opts = dfs::Opts::tool(o.tool.as_deref().unwrap_or("serp"));
    opts.cache_sec = o.cache_sec;
    let (result, cost, _) = dfs::one(
        &format!("/v3/serp/{engine}/organic/live/advanced"),
        Value::Object(task),
        &opts,
    )
    .await?;
    if result.is_null() {
        return Ok(Serp::empty(keyword, cost));
    }
    Ok(resolve_google_urls(normalize(&result, cost)).await)
}

/// Google's UULE parameter for a canonical location name.
pub fn uule_for(canonical: &str) -> String {
    use base64::Engine as _;
    let b = canonical.as_bytes();
    let key = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let len_char = key.chars().nth(b.len()).unwrap_or('A');
    format!(
        "w+CAIQICI{len_char}{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
    )
}

pub fn google_search_url(
    keyword: &str,
    canonical: Option<&str>,
    hl: Option<&str>,
    gl: Option<&str>,
    num: Option<i64>,
    domain: Option<&str>,
) -> String {
    let base = format!("https://www.{}/search", domain.unwrap_or("google.com"));
    let mut u = url::Url::parse(&base)
        .unwrap_or_else(|_| url::Url::parse("https://www.google.com/search").expect("static url"));
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("q", keyword);
        if let Some(h) = hl.filter(|s| !s.is_empty()) {
            q.append_pair("hl", h);
        }
        if let Some(g) = gl.filter(|s| !s.is_empty()) {
            q.append_pair("gl", g);
        }
        if let Some(n) = num.filter(|n| *n != 0) {
            q.append_pair("num", &n.to_string());
        }
        if let Some(c) = canonical.filter(|s| !s.is_empty()) {
            q.append_pair("uule", &uule_for(c));
        }
        q.append_pair("pws", "0");
    }
    u.to_string()
}

fn pick_proxy() -> Option<String> {
    let list: Vec<String> = settings::get("proxies", "")
        .split('\n')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if list.is_empty() {
        return None;
    }
    Some(list[rand::random_range(0..list.len())].clone())
}

/// Best-effort Google HTML scrape (own IP / proxies).
pub async fn scrape_google_html(keyword: &str, o: &SerpOptions) -> Result<Serp> {
    let lang = o.language_code.as_deref().unwrap_or("en");
    let url = google_search_url(
        keyword,
        o.location_name.as_deref(),
        Some(lang),
        None,
        Some(o.depth.unwrap_or(100).min(100)),
        None,
    );
    let ua = if o.device.as_deref() == Some("mobile") {
        "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"
    } else {
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
    };
    let method = o.method.as_deref().unwrap_or("dfs");
    let proxy = if method == "proxies" {
        pick_proxy()
    } else {
        None
    };
    if method == "own_ip" {
        tokio::time::sleep(Duration::from_secs_f64(o.delay_sec.unwrap_or(3.0).max(3.0))).await;
    }
    let mut b = reqwest::Client::builder();
    if let Some(p) = &proxy {
        b = b.proxy(reqwest::Proxy::all(p)?);
    }
    let html = b
        .build()?
        .get(&url)
        .header("user-agent", ua)
        .header("accept-language", format!("{lang},en;q=0.8"))
        .send()
        .await?
        .text()
        .await?;
    let lower = html.to_lowercase();
    if lower.contains("detected unusual traffic") || lower.contains("recaptcha") {
        bail!(
            "Google served a CAPTCHA / bot-detection page. Use proxies or the DataForSEO SERP API."
        );
    }
    let doc = scraper::Html::parse_document(&html);
    let sel = |s: &str| scraper::Selector::parse(s).expect("static selector");
    let mut serp = Serp {
        keyword: keyword.to_string(),
        check_url: Some(json!(url)),
        ai_overview: Value::Null,
        ..Default::default()
    };
    let (a_sel, h3, desc) = (
        sel("a[href^='http']"),
        sel("h3"),
        sel("div[data-sncf], div.VwiC3b"),
    );
    let mut pos = 0;
    for el in doc.select(&sel("div.g, div[data-sokoban-container], div.MjjYud")) {
        let Some(href) = el
            .select(&a_sel)
            .next()
            .and_then(|a| a.value().attr("href"))
        else {
            continue;
        };
        let title = el
            .select(&h3)
            .next()
            .map(|h| h.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        if title.is_empty() || serp.organic().any(|x| x.url.as_deref() == Some(href)) {
            continue;
        }
        pos += 1;
        let d = el
            .select(&desc)
            .next()
            .map(|h| h.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        serp.items.push(SerpItem {
            kind: "organic".into(),
            position: pos,
            rank_group: pos,
            url: Some(href.to_string()),
            domain: Some(domain_of(href)),
            title: Some(title),
            description: Some(json!(d)),
            ..Default::default()
        });
        serp.organic_idx.push(serp.items.len() - 1);
    }
    for el in doc.select(&sel("div[jsname][data-q], div.related-question-pair")) {
        let q = el
            .value()
            .attr("data-q")
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| el.text().collect::<String>().trim().to_string());
        if !q.is_empty() {
            serp.paa.push(json!({ "question": q }));
        }
    }
    if !serp.paa.is_empty() {
        serp.features.push("people_also_ask".into());
    }
    if doc
        .select(&sel(
            "div[data-attrid='kc:/local:one line summary'], div.VkpGBb",
        ))
        .next()
        .is_some()
    {
        serp.features.push("local_pack".into());
    }
    if doc.select(&sel("#tads, #tadsb")).next().is_some() {
        serp.features.push("paid".into());
    }
    serp.features.push("organic".into());
    Ok(serp)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn domains_and_uule() {
        assert!(is_goto("https://www.google.com/goto?url=x"));
        assert_eq!(
            guess_domain(
                &json!({"url":"https://www.google.com/url?q=1","breadcrumb":"https://www.reddit.com › r"})
            ),
            Some("reddit.com".into())
        );
        assert_eq!(
            guess_domain(
                &json!({"url":"https://google.com/goto?x","website_name":"YouTube · Channel"})
            ),
            Some("youtube.com".into())
        );
        assert_eq!(
            clean_url("https://a.com/p?srsltid=1&x=a b"),
            "https://a.com/p?x=a+b"
        );
        assert_eq!(
            uule_for("New York,New York,United States"),
            "w+CAIQICIfTmV3IFlvcmssTmV3IFlvcmssVW5pdGVkIFN0YXRlcw"
        );
        let r = normalize(
            &json!({"keyword":"k","item_types":["organic","paid","organic"],"items":[
            {"type":"paid","rank_group":1,"title":"Ad","url":"https://ad.com/","domain":"ad.com"},
            {"type":"organic","rank_absolute":2,"rank_group":1,"url":"https://www.x.com/a","domain":"www.x.com","title":"X"}]}),
            0.002,
        );
        assert_eq!(r.features, vec!["organic", "paid"]);
        assert_eq!(r.ads[0].block, "top");
        assert_eq!(r.organic().next().map(|i| i.position), Some(2));
    }
}
