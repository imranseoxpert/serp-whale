//! Ports of src/lib/tools/{nap,log-analysis}.ts, src/lib/shared/bots.ts and the routes nap-finder,
//! log-analysis.

use crate::api::{ApiResult, Req, ok};
use crate::js::{arr, or, str_or};
use crate::serp;
use crate::tools::serp_tools::serp_opts;
use crate::{db, reports, util};
use anyhow::{Result, anyhow};
use axum::Router;
use axum::extract::{FromRequest, Multipart, Request};
use axum::routing::{get, post};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

pub fn router() -> Router {
    Router::new()
        .route("/api/nap-finder", get(nap_get).post(nap_post))
        .route("/api/log-analysis", post(log_route))
}

/* ---------------- N.A.P finder ---------------- */

pub const DEFAULT_TERMS: &[&str] = &[
    r#""[business]" "[phone]""#,
    r#""[business]" "[address_line_1]""#,
    r#""[business]" "[address_line_1]" - "[phone]""#,
    r#""[phone]" - "[address_line_1]" - "[business]""#,
    r#""[business]" "[city]" "[phone]""#,
    r#""[business]" "[city]" "[state]""#,
    r#""[address_line_1]" "[city]" "[postal_code]""#,
    r#""[address_line_1]" "[phone]""#,
    r#""[phone]""#,
    r#""[business]" "[postal_code]""#,
    r#""[business]" "[city]" "[address_line_1]""#,
    r#""[business]" reviews "[city]""#,
    r#""[business]" "[address_line_2]" "[city]""#,
    r#""[business]" "[state]" "[phone]""#,
];

pub fn expand_terms(c: &Value) -> Vec<Value> {
    static EMPTY_Q: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"""\s*"#).unwrap());
    let phones: Vec<String> = arr(&c["phones"]).iter().map(crate::js::string).collect();
    let phones = if phones.is_empty() {
        vec![String::new()]
    } else {
        phones
    };
    let f = |k: &str| str_or(&c[k], "undefined");
    let line2 = str_or(&c["address_line_2"], "");
    let mut out: Vec<Value> = Vec::new();
    for t in arr(&c["terms"]).iter().map(crate::js::string) {
        for phone in &phones {
            let term = t
                .replace("[business]", &f("business"))
                .replace("[address_line_1]", &f("address_line_1"))
                .replace("[address_line_2]", &line2)
                .replace("[city]", &f("city"))
                .replace("[state]", &f("state"))
                .replace("[postal_code]", &f("postal_code"))
                .replace("[phone]", phone);
            let term = crate::scrape::squash(&EMPTY_Q.replace_all(&term, ""));
            if term.is_empty()
                || (t.contains("[phone]") && phone.is_empty())
                || (t.contains("[address_line_2]") && !util::truthy(&c["address_line_2"]))
            {
                continue;
            }
            let full = format!(
                "{term}{}",
                arr(&c["exclude"])
                    .iter()
                    .map(|d| format!(" -site:{}", crate::js::string(d)))
                    .collect::<String>()
            );
            if !out.iter().any(|o| o["term"] == full.as_str()) {
                out.push(json!({ "term": full, "template": t }));
            }
        }
    }
    out
}

fn digits(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_digit()).collect()
}

pub fn start_nap(ws: i64, c: Value) -> Result<i64> {
    let terms = expand_terms(&c);
    let mut cfg = c.clone();
    cfg["expanded"] = json!(terms.len());
    let name = if util::truthy(&c["name"]) {
        crate::js::string(&c["name"])
    } else {
        format!("{} · N.A.P", str_or(&c["business"], "undefined"))
    };
    let id = reports::create(ws, "nap-finder", &name, &cfg, terms.len() as i64)?;
    reports::run_job(id, move |ctx| async move {
        let method = str_or(&c["method"], "dfs");
        let opts = serp_opts(&c, 30, "nap-finder", Some(7 * 86400));
        let rows: Arc<Mutex<Vec<(Option<String>, Value)>>> = Arc::default();
        let done = Arc::new(AtomicUsize::new(0));
        let phones: Vec<String> = arr(&c["phones"]).iter().map(crate::js::string).collect();
        util::p_map(terms, if method == "dfs" { 6 } else { 1 }, |t, _| {
            let (ctx, opts, rows, done, phones, c) =
                (&ctx, &opts, rows.clone(), done.clone(), &phones, &c);
            async move {
                if ctx.cancelled() {
                    return;
                }
                let term = str_or(&t["term"], "");
                let res = async {
                    let s = serp::fetch(&term, opts).await?;
                    ctx.cost(s.cost);
                    let addr = c["address_line_1"]
                        .as_str()
                        .ok_or_else(|| {
                            anyhow!("Cannot read properties of undefined (reading 'toLowerCase')")
                        })?
                        .to_lowercase();
                    let biz = str_or(&c["business"], "undefined").to_lowercase();
                    let mut found = Vec::new();
                    for o in s.organic() {
                        let Some(url) = o.url.as_ref().filter(|u| !u.is_empty()) else {
                            continue;
                        };
                        let desc_v = o.description.clone().unwrap_or(Value::Null);
                        let desc = str_or(&desc_v, "");
                        let mentions_phone = phones
                            .iter()
                            .any(|p| !p.is_empty() && digits(&desc).contains(&digits(p)));
                        let title = o.title.clone().unwrap_or_else(|| "null".into());
                        let mut d = Map::new();
                        d.insert("term".into(), json!(term));
                        d.insert("template".into(), t["template"].clone());
                        d.insert("position".into(), json!(o.position));
                        d.insert("url".into(), json!(url));
                        d.insert("domain".into(), json!(o.domain));
                        d.insert("title".into(), json!(o.title));
                        crate::js::put(&mut d, "snippet", o.description.clone());
                        d.insert("mentions_phone".into(), json!(mentions_phone));
                        d.insert(
                            "mentions_address".into(),
                            json!(desc.to_lowercase().contains(&addr)),
                        );
                        d.insert(
                            "mentions_name".into(),
                            json!(format!("{title} {desc}").to_lowercase().contains(&biz)),
                        );
                        found.push((Some(format!("{term}::{url}")), Value::Object(d)));
                    }
                    rows.lock().unwrap_or_else(|e| e.into_inner()).extend(found);
                    Ok::<(), anyhow::Error>(())
                }
                .await;
                if let Err(e) = res {
                    ctx.log(&format!("{term}: {e}"));
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                ctx.progress(d as i64, None);
            }
        })
        .await;
        let rows = rows.lock().unwrap_or_else(|e| e.into_inner()).clone();
        reports::add_items(ctx.id, "row", &rows)?;
        let domains: HashSet<String> = rows.iter().map(|(_, d)| d["domain"].to_string()).collect();
        Ok(json!({ "results": rows.len(), "domains": domains.len() }))
    });
    Ok(id)
}

async fn nap_get(_r: Req) -> ApiResult {
    ok(json!({ "defaultTerms": DEFAULT_TERMS }))
}

async fn nap_post(r: Req) -> ApiResult {
    let mut c = r.body.as_object().cloned().unwrap_or_default();
    let phones: Vec<String> = arr(r.b("phones"))
        .iter()
        .map(|p| crate::js::string(p).trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    c.insert("phones".into(), json!(phones));
    let terms = if arr(r.b("terms")).is_empty() {
        json!(DEFAULT_TERMS)
    } else {
        r.b("terms").clone()
    };
    c.insert("terms".into(), terms);
    c.insert("exclude".into(), or(r.b("exclude"), &json!([])).clone());
    c.insert(
        "location_code".into(),
        db::num(r.b_num("location_code", 2840.0)),
    );
    c.insert(
        "device".into(),
        or(r.b("device"), &json!("desktop")).clone(),
    );
    c.insert("method".into(), or(r.b("method"), &json!("dfs")).clone());
    let c = Value::Object(c);
    if !util::truthy(&c["business"]) {
        return Err(anyhow!("Business name required").into());
    }
    if util::truthy(r.b("preview")) {
        return ok(json!({ "terms": expand_terms(&c) }));
    }
    ok(json!({ "id": start_nap(r.ws, c)? }))
}

/* ---------------- log analysis ---------------- */

pub struct Bot {
    pub id: &'static str,
    pub name: &'static str,
    pub re: fancy_regex::Regex,
    pub kind: &'static str,
}

pub static BOTS: LazyLock<Vec<Bot>> = LazyLock::new(|| {
    let list: &[(&str, &str, &str, &str)] = &[
        (
            "googlebot",
            "Googlebot",
            "Googlebot(?!-Image|-Video|-News)",
            "search",
        ),
        (
            "googlebot-image",
            "Googlebot Image",
            "Googlebot-Image",
            "search",
        ),
        (
            "google-other",
            "Google-Other / InspectionTool",
            "GoogleOther|Google-InspectionTool|Storebot-Google",
            "search",
        ),
        (
            "google-extended",
            "Google-Extended (Gemini training)",
            "Google-Extended",
            "ai",
        ),
        ("bingbot", "Bingbot", "bingbot", "search"),
        ("yandex", "YandexBot", "YandexBot", "search"),
        ("duckduck", "DuckDuckBot", "DuckDuckBot", "search"),
        ("baidu", "Baiduspider", "Baiduspider", "search"),
        ("applebot", "Applebot", "Applebot(?!-Extended)", "search"),
        (
            "applebot-ext",
            "Applebot-Extended",
            "Applebot-Extended",
            "ai",
        ),
        ("gptbot", "GPTBot", "GPTBot", "ai"),
        ("oai-searchbot", "OAI-SearchBot", "OAI-SearchBot", "ai"),
        ("chatgpt-user", "ChatGPT-User", "ChatGPT-User", "ai"),
        ("claudebot", "ClaudeBot", "ClaudeBot|anthropic-ai", "ai"),
        (
            "claude-user",
            "Claude-User / Claude-SearchBot",
            "Claude-User|Claude-SearchBot|Claude-Web",
            "ai",
        ),
        ("perplexitybot", "PerplexityBot", "PerplexityBot", "ai"),
        (
            "perplexity-user",
            "Perplexity-User",
            "Perplexity-User",
            "ai",
        ),
        ("bytespider", "Bytespider", "Bytespider", "ai"),
        ("ccbot", "CCBot (Common Crawl)", "CCBot", "ai"),
        (
            "meta-ai",
            "Meta-ExternalAgent / FacebookBot",
            "meta-externalagent|FacebookBot|meta-externalfetcher",
            "ai",
        ),
        ("amazonbot", "Amazonbot", "Amazonbot", "ai"),
        ("mistral", "MistralAI-User", "MistralAI-User", "ai"),
        ("cohere", "cohere-ai", "cohere-ai", "ai"),
        ("youbot", "YouBot", "YouBot", "ai"),
        ("diffbot", "Diffbot", "Diffbot", "ai"),
        ("ahrefs", "AhrefsBot", "AhrefsBot", "other"),
        ("semrush", "SemrushBot", "SemrushBot", "other"),
        ("mj12", "MJ12bot", "MJ12bot", "other"),
        ("dotbot", "DotBot", "DotBot", "other"),
    ];
    // INFALLIBLE: static patterns.
    list.iter()
        .map(|(id, name, re, kind)| Bot {
            id,
            name,
            re: fancy_regex::Regex::new(&format!("(?i){re}")).expect("bot regex"),
            kind,
        })
        .collect()
});

pub fn bot_for(ua: &str) -> Option<&'static Bot> {
    BOTS.iter().find(|b| b.re.is_match(ua).unwrap_or(false))
}

#[derive(Clone)]
pub struct LogLine {
    pub date: String,
    pub hour: usize,
    pub path: String,
    pub status: f64,
    pub bytes: f64,
    pub bot: Option<&'static Bot>,
}

fn parse_ts(ts: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeZone, Utc};
    if ts.len() == 19 && ts.chars().all(|c| c.is_ascii_digit()) {
        let ms = ts.parse::<f64>().ok()? / 1e6;
        return Utc.timestamp_millis_opt(ms as i64).single();
    }
    if let Ok(d) = DateTime::parse_from_rfc3339(ts) {
        return Some(d.with_timezone(&Utc));
    }
    for f in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(n) = NaiveDateTime::parse_from_str(ts, f) {
            return chrono::Local
                .from_local_datetime(&n)
                .single()
                .map(|d| d.with_timezone(&Utc));
        }
    }
    NaiveDate::parse_from_str(ts, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .map(|n| Utc.from_utc_datetime(&n))
}

pub fn parse_line(line: &str) -> Option<LogLine> {
    static COMBINED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) (\S+)(?: "([^"]*)" "([^"]*)")?"#).unwrap()
    });
    static DT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(\d{2})/(\w{3})/(\d{4}):(\d{2})").unwrap());
    const MONTHS: &[(&str, &str)] = &[
        ("Jan", "01"),
        ("Feb", "02"),
        ("Mar", "03"),
        ("Apr", "04"),
        ("May", "05"),
        ("Jun", "06"),
        ("Jul", "07"),
        ("Aug", "08"),
        ("Sep", "09"),
        ("Oct", "10"),
        ("Nov", "11"),
        ("Dec", "12"),
    ];
    if line.starts_with('{') {
        let j: Value = serde_json::from_str(line).ok()?;
        let first = |keys: &[&str], d: &str| -> String {
            for k in keys {
                if !j[*k].is_null() {
                    return crate::js::string(&j[*k]);
                }
            }
            d.to_string()
        };
        let firstn = |keys: &[&str]| -> f64 {
            for k in keys {
                if !j[*k].is_null() {
                    return crate::js::number(&j[*k]);
                }
            }
            0.0
        };
        let ua = first(
            &[
                "ClientRequestUserAgent",
                "http_user_agent",
                "user_agent",
                "ua",
            ],
            "",
        );
        let ts = first(
            &["EdgeStartTimestamp", "time", "timestamp", "@timestamp"],
            "",
        );
        let d = parse_ts(&ts);
        return Some(LogLine {
            date: d
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_default(),
            hour: d.map(|d| chrono::Timelike::hour(&d) as usize).unwrap_or(0),
            path: first(&["ClientRequestURI", "request_uri", "uri", "path"], "/"),
            status: firstn(&["EdgeResponseStatus", "status"]),
            bytes: firstn(&["EdgeResponseBytes", "body_bytes_sent", "bytes"]),
            bot: bot_for(&ua),
        });
    }
    let m = COMBINED.captures(line)?;
    let dm = DT.captures(&m[2]);
    let date = dm
        .as_ref()
        .map(|d| {
            format!(
                "{}-{}-{}",
                &d[3],
                MONTHS
                    .iter()
                    .find(|x| x.0 == &d[2])
                    .map(|x| x.1)
                    .unwrap_or("01"),
                &d[1]
            )
        })
        .unwrap_or_default();
    let bytes = &m[6];
    Some(LogLine {
        date,
        hour: dm.as_ref().and_then(|d| d[4].parse().ok()).unwrap_or(0),
        path: m[4].to_string(),
        status: m[5].parse().unwrap_or(f64::NAN),
        bytes: if bytes == "-" {
            0.0
        } else {
            bytes.parse().unwrap_or(f64::NAN)
        },
        bot: bot_for(m.get(8).map(|x| x.as_str()).unwrap_or("")),
    })
}

/// user-agent (lowercased) → (allow, disallow), in first-seen order.
pub type RobotsRules = Vec<(String, Vec<String>, Vec<String>)>;

pub fn parse_robots(txt: &str) -> RobotsRules {
    let mut rules: RobotsRules = Vec::new();
    let mut agents: Vec<String> = Vec::new();
    let mut last_was_rule = false;
    for raw in txt.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let (k, v) = match line.split_once(':') {
            Some((k, v)) => (k, v.trim()),
            None => (line, ""),
        };
        let key = k.trim().to_lowercase();
        if key == "user-agent" {
            if last_was_rule {
                agents.clear();
            }
            last_was_rule = false;
            let a = v.to_lowercase();
            agents.push(a.clone());
            if !rules.iter().any(|r| r.0 == a) {
                rules.push((a, vec![], vec![]));
            }
        } else if key == "disallow" || key == "allow" {
            last_was_rule = true;
            for a in &agents {
                if let Some(r) = rules.iter_mut().find(|r| &r.0 == a) {
                    if key == "allow" {
                        r.1.push(v.to_string())
                    } else {
                        r.2.push(v.to_string())
                    }
                }
            }
        }
    }
    rules
}

fn robots_blocks(rules: &RobotsRules, bot_name: &str, path: &str) -> bool {
    let ua = bot_name.to_lowercase();
    let group = rules
        .iter()
        .find(|r| r.0 != "*" && ua.contains(&r.0))
        .or_else(|| rules.iter().find(|r| r.0 == "*"));
    let Some(group) = group else { return false };
    let best = |pats: &[String]| -> Option<usize> {
        pats.iter()
            .filter(|p| !p.is_empty())
            .filter(|p| {
                let mut re = String::from("^");
                for ch in p.chars() {
                    match ch {
                        '*' => re.push_str(".*"),
                        '.' | '+' | '?' | '^' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                            re.push('\\');
                            re.push(ch);
                        }
                        c => re.push(c),
                    }
                }
                Regex::new(&re).map(|r| r.is_match(path)).unwrap_or(false)
            })
            .map(|p| p.encode_utf16().count())
            .max()
    };
    let (Some(d), a) = (best(&group.2), best(&group.1)) else {
        return false;
    };
    !matches!(a, Some(a) if a >= d)
}

fn status_class(s: f64) -> String {
    format!(
        "{}xx",
        crate::js::number_to_string(s).chars().next().unwrap_or('N')
    )
}

fn group_thousands(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

pub fn start_log_analysis(ws: i64, cfg: Value, lines: Vec<String>) -> Result<i64> {
    let mut stored = cfg.as_object().cloned().unwrap_or_default();
    stored.insert("lines".into(), json!(lines.len()));
    stored.insert("sitemapUrls".into(), json!(arr(&cfg["sitemapUrls"]).len()));
    let name = if util::truthy(&cfg["name"]) {
        crate::js::string(&cfg["name"])
    } else {
        format!("Log analysis · {} lines", group_thousands(lines.len()))
    };
    let id = reports::create(
        ws,
        "log-analysis",
        &name,
        &Value::Object(stored),
        lines.len() as i64,
    )?;
    reports::run_job(id, move |ctx| async move {
        let robots = cfg["robots"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let rules = robots.as_deref().map(parse_robots).unwrap_or_default();
        struct PerBot {
            hits: u64,
            bytes: f64,
            statuses: Vec<(String, u64)>,
            paths: Vec<(String, u64)>,
            path_ix: HashMap<String, usize>,
            last_seen: String,
            hours: [u64; 24],
        }
        struct PathAgg {
            hits: u64,
            bots: Vec<&'static str>,
            last_seen: String,
            statuses: Vec<(String, u64)>,
        }
        fn bump(v: &mut Vec<(String, u64)>, k: &str) {
            match v.iter_mut().find(|x| x.0 == k) {
                Some(x) => x.1 += 1,
                None => v.push((k.to_string(), 1)),
            }
        }
        let mut daily: Vec<(String, Vec<(String, u64)>)> = Vec::new();
        let mut per_bot: Vec<(&'static str, PerBot)> = Vec::new();
        let mut paths_all: Vec<(String, PathAgg)> = Vec::new();
        let mut path_ix: HashMap<String, usize> = HashMap::new();
        let mut violations: Vec<(String, &'static str, String, u64)> = Vec::new();
        let mut status_totals: Vec<(String, u64)> = Vec::new();
        let (mut parsed, mut bot_hits, mut human_hits, mut ai_hits, mut search_hits) =
            (0u64, 0u64, 0u64, 0u64, 0u64);
        for (i, raw) in lines.iter().enumerate() {
            let Some(l) = parse_line(raw) else { continue };
            parsed += 1;
            bump(&mut status_totals, &status_class(l.status));
            let Some(bot) = l.bot else {
                human_hits += 1;
                continue;
            };
            bot_hits += 1;
            if bot.kind == "ai" {
                ai_hits += 1;
            }
            if bot.kind == "search" {
                search_hits += 1;
            }
            match daily.iter_mut().find(|d| d.0 == l.date) {
                Some(d) => bump(&mut d.1, bot.id),
                None => daily.push((l.date.clone(), vec![(bot.id.to_string(), 1)])),
            }
            let pb = match per_bot.iter().position(|p| p.0 == bot.id) {
                Some(ix) => &mut per_bot[ix].1,
                None => {
                    per_bot.push((
                        bot.id,
                        PerBot {
                            hits: 0,
                            bytes: 0.0,
                            statuses: vec![],
                            paths: vec![],
                            path_ix: HashMap::new(),
                            last_seen: String::new(),
                            hours: [0; 24],
                        },
                    ));
                    &mut per_bot.last_mut().expect("just pushed").1
                }
            };
            pb.hits += 1;
            pb.bytes += l.bytes;
            bump(&mut pb.statuses, &crate::js::number_to_string(l.status));
            match pb.path_ix.get(&l.path) {
                Some(&ix) => pb.paths[ix].1 += 1,
                None => {
                    pb.path_ix.insert(l.path.clone(), pb.paths.len());
                    pb.paths.push((l.path.clone(), 1));
                }
            }
            if l.date > pb.last_seen {
                pb.last_seen = l.date.clone();
            }
            if l.hour < 24 {
                pb.hours[l.hour] += 1;
            }
            let pa = match path_ix.get(&l.path) {
                Some(&ix) => &mut paths_all[ix].1,
                None => {
                    path_ix.insert(l.path.clone(), paths_all.len());
                    paths_all.push((
                        l.path.clone(),
                        PathAgg {
                            hits: 0,
                            bots: vec![],
                            last_seen: String::new(),
                            statuses: vec![],
                        },
                    ));
                    &mut paths_all.last_mut().expect("just pushed").1
                }
            };
            pa.hits += 1;
            if !pa.bots.contains(&bot.id) {
                pa.bots.push(bot.id);
            }
            if l.date > pa.last_seen {
                pa.last_seen = l.date.clone();
            }
            bump(&mut pa.statuses, &crate::js::number_to_string(l.status));
            if robots.is_some() {
                let name = bot.name.split(' ').next().unwrap_or("");
                if robots_blocks(&rules, name, &l.path) {
                    let k = format!("{}::{}", bot.id, l.path);
                    match violations.iter_mut().find(|v| v.0 == k) {
                        Some(v) => v.3 += 1,
                        None => violations.push((k, bot.id, l.path.clone(), 1)),
                    }
                }
            }
            if i % 50000 == 0 {
                ctx.progress(i as i64, None);
            }
        }
        ctx.progress(lines.len() as i64, None);
        let sum = |st: &[(String, u64)], p: char| {
            st.iter()
                .filter(|(s, _)| s.starts_with(p))
                .map(|x| x.1)
                .sum::<u64>()
        };
        let bot_meta = |id: &str| BOTS.iter().find(|b| b.id == id);
        let bot_rows: Vec<(Option<String>, Value)> = per_bot
            .iter()
            .map(|(id, v)| {
                let mut top = v.paths.clone();
                top.sort_by_key(|x| std::cmp::Reverse(x.1));
                let top: Vec<String> = top.iter().take(10).map(|(p, n)| format!("{p} ({n})")).collect();
                (
                    Some(id.to_string()),
                    json!({
                        "bot": id, "name": bot_meta(id).map(|b| b.name).unwrap_or(id), "kind": bot_meta(id).map(|b| b.kind).unwrap_or("other"),
                        "hits": v.hits, "bytes": db::num(v.bytes), "last_seen": v.last_seen, "s2xx": sum(&v.statuses, '2'), "s3xx": sum(&v.statuses, '3'),
                        "s4xx": sum(&v.statuses, '4'), "s5xx": sum(&v.statuses, '5'), "unique_paths": v.paths.len(), "top_paths": top, "hours": v.hours.to_vec(),
                    }),
                )
            })
            .collect();
        reports::add_items(ctx.id, "bot", &bot_rows)?;
        let mut days = daily.clone();
        days.sort_by(|a, b| a.0.cmp(&b.0));
        let day_rows: Vec<(Option<String>, Value)> = days
            .iter()
            .map(|(date, v)| {
                let mut m = Map::new();
                m.insert("date".into(), json!(date));
                for (k, n) in v {
                    m.insert(k.clone(), json!(n));
                }
                (Some(date.clone()), Value::Object(m))
            })
            .collect();
        reports::add_items(ctx.id, "daily", &day_rows)?;
        let mut path_rows: Vec<(String, u64, Vec<&'static str>, String, u64, u64)> = paths_all
            .iter()
            .map(|(p, v)| {
                (
                    p.clone(),
                    v.hits,
                    v.bots.clone(),
                    v.last_seen.clone(),
                    sum(&v.statuses, '4'),
                    sum(&v.statuses, '5'),
                )
            })
            .collect();
        path_rows.sort_by_key(|x| std::cmp::Reverse(x.1));
        let items: Vec<(Option<String>, Value)> =
            path_rows.iter().take(5000).map(|(p, h, b, l, s4, s5)| (Some(p.clone()), json!({ "path": p, "hits": h, "bots": b, "last_seen": l, "s4xx": s4, "s5xx": s5 }))).collect();
        reports::add_items(ctx.id, "path", &items)?;
        let viol: Vec<(Option<String>, Value)> = violations
            .iter()
            .map(|(k, bot, path, hits)| {
                let mut m = Map::new();
                m.insert("bot".into(), json!(bot));
                m.insert("path".into(), json!(path));
                m.insert("hits".into(), json!(hits));
                crate::js::put(&mut m, "name", bot_meta(bot).map(|b| json!(b.name)));
                (Some(k.clone()), Value::Object(m))
            })
            .collect();
        reports::add_items(ctx.id, "violation", &viol)?;
        let stale_days = if cfg["staleDays"].is_null() {
            30.0
        } else {
            crate::js::number(&cfg["staleDays"])
        };
        let crawled: HashMap<String, String> = path_rows
            .iter()
            .filter(|p| p.2.contains(&"googlebot"))
            .map(|p| (p.0.clone(), p.3.clone()))
            .collect();
        let latest = days
            .last()
            .map(|d| d.0.clone())
            .unwrap_or_else(util::today_iso);
        let day_ms = |s: &str| {
            chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .map(|d| d.and_utc().timestamp_millis())
        };
        let mut stale: Vec<(Option<String>, Value)> = Vec::new();
        let sitemap_urls: Vec<String> = arr(&cfg["sitemapUrls"])
            .iter()
            .map(crate::js::string)
            .collect();
        for u in &sitemap_urls {
            let Ok(p) = url::Url::parse(u) else { continue };
            let path = p.path().to_string();
            let last = crawled
                .get(&path)
                .or_else(|| crawled.get(path.trim_end_matches('/')))
                .cloned();
            let days_n = last.as_ref().and_then(|l| {
                Some(((day_ms(&latest)? - day_ms(l)?) as f64 / 86400000.0 + 0.5).floor())
            });
            if days_n.is_none_or(|d| d >= stale_days) {
                stale.push((
                    Some(u.clone()),
                    json!({ "url": u, "last_crawl": last, "days": days_n.map(db::num) }),
                ));
            }
        }
        reports::add_items(ctx.id, "stale", &stale)?;
        if !sitemap_urls.is_empty() {
            static ASSET: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(r"(?i)\.(css|js|png|jpe?g|gif|svg|webp|ico|woff2?|xml|txt|json)$")
                    .unwrap()
            });
            let sm: HashSet<String> = sitemap_urls
                .iter()
                .map(|u| match url::Url::parse(u) {
                    Ok(p) => p.path().strip_suffix('/').unwrap_or(p.path()).to_string(),
                    Err(_) => u.clone(),
                })
                .collect();
            let orphans: Vec<(Option<String>, Value)> = path_rows
                .iter()
                .filter(|p| {
                    let bare = p.0.split('?').next().unwrap_or("");
                    p.2.contains(&"googlebot")
                        && !sm.contains(bare.strip_suffix('/').unwrap_or(bare))
                        && !ASSET.is_match(&p.0)
                })
                .take(2000)
                .map(|p| {
                    (
                        Some(p.0.clone()),
                        json!({ "path": p.0, "hits": p.1, "last_seen": p.3 }),
                    )
                })
                .collect();
            reports::add_items(ctx.id, "orphan", &orphans)?;
        }
        let mut totals = Map::new();
        for (k, n) in &status_totals {
            totals.insert(k.clone(), json!(n));
        }
        Ok(json!({
            "parsed": parsed, "botHits": bot_hits, "humanHits": human_hits, "aiHits": ai_hits, "searchHits": search_hits, "bots": per_bot.len(),
            "statusTotals": totals, "violations": violations.len(), "stale": stale.len(), "days": daily.len(),
        }))
    });
    Ok(id)
}

async fn log_route(req: Request) -> ApiResult {
    let ws = crate::workspace::from_headers(req.headers());
    let mut mp = Multipart::from_request(req, &())
        .await
        .map_err(|e| anyhow!("{e}"))?;
    let mut lines: Vec<String> = Vec::new();
    let mut fields: HashMap<String, String> = HashMap::new();
    let mut files = 0;
    while let Some(field) = mp.next_field().await.map_err(|e| anyhow!("{e}"))? {
        let name = field.name().unwrap_or("").to_string();
        if name == "files" {
            files += 1;
            let fname = field.file_name().unwrap_or("").to_string();
            let bytes = field.bytes().await.map_err(|e| anyhow!("{e}"))?;
            let text = if fname.ends_with(".gz") {
                use std::io::Read;
                let mut s = String::new();
                flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut s)?;
                s
            } else {
                String::from_utf8_lossy(&bytes).into_owned()
            };
            lines.extend(
                text.split('\n')
                    .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
                    .filter(|l| !l.is_empty()),
            );
        } else {
            let v = field.text().await.map_err(|e| anyhow!("{e}"))?;
            fields.entry(name).or_insert(v);
        }
    }
    if files == 0 {
        return Err(anyhow!("Upload at least one log file").into());
    }
    let sitemap_urls: Vec<String> = fields
        .get("sitemapUrls")
        .map(|s| {
            s.split('\n')
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let mut cfg = Map::new();
    crate::js::put(
        &mut cfg,
        "name",
        fields
            .get("name")
            .filter(|s| !s.is_empty())
            .map(|s| json!(s)),
    );
    crate::js::put(
        &mut cfg,
        "robots",
        fields
            .get("robots")
            .filter(|s| !s.is_empty())
            .map(|s| json!(s)),
    );
    cfg.insert("sitemapUrls".into(), json!(sitemap_urls));
    let stale = match fields.get("staleDays") {
        Some(s) => crate::js::number(&json!(s)),
        None => 30.0,
    };
    cfg.insert("staleDays".into(), db::num(stale));
    ok(json!({ "id": start_log_analysis(ws, Value::Object(cfg), lines)? }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn logs_and_robots() {
        let l = parse_line(r#"66.249.66.1 - - [10/Nov/2026:13:55:36 +0000] "GET /a?x=1 HTTP/1.1" 200 512 "-" "Mozilla/5.0 (compatible; Googlebot/2.1)""#).unwrap();
        assert_eq!(l.date, "2026-11-10");
        assert_eq!(l.hour, 13);
        assert_eq!(l.bot.map(|b| b.id), Some("googlebot"));
        assert_eq!(
            bot_for("Googlebot-Image/1.0").map(|b| b.id),
            Some("googlebot-image")
        );
        let r = parse_robots("User-agent: *\nDisallow: /private\nAllow: /private/ok\n");
        assert!(robots_blocks(&r, "Googlebot", "/private/x"));
        assert!(!robots_blocks(&r, "Googlebot", "/private/ok/y"));
        assert_eq!(group_thousands(1234567), "1,234,567");
        let t = expand_terms(
            &json!({"business":"Acme","address_line_1":"1 Main","city":"X","state":"Y","postal_code":"9","phones":[],"terms":[r#""[business]" "[phone]""#, r#""[business]" "[city]""#],"exclude":["yelp.com"]}),
        );
        assert_eq!(
            t,
            vec![
                json!({"term": r#""Acme" "X" -site:yelp.com"#, "template": r#""[business]" "[city]""#})
            ]
        );
    }
}
