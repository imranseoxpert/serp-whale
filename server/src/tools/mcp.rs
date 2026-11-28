//! Port of src/app/api/mcp/route.ts: a stateless MCP server (JSON-RPC 2.0 over Streamable HTTP).
//! Intentional difference: the original accepted `Authorization: Bearer undefined` when an app
//! password was set (no team token matched); this port only accepts the password or a real token.

use crate::js::{arr, or, str_or};
use crate::keyword_metrics::{self as km, Loc};
use crate::serp::{self, SerpOptions};
use crate::tools::{
    automations, competitors, gmb_tracker, gsc, keywords, llm_tracker, rank_tracker,
};
use crate::util::days_ago_iso;
use crate::{db, dfs, settings};
use anyhow::{Result, anyhow};
use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use rusqlite::params;
use serde_json::{Value, json};

pub fn router() -> Router {
    Router::new().route("/api/mcp", get(info).post(rpc))
}

fn obj(props: Value, required: &[&str]) -> Value {
    if required.is_empty() {
        json!({ "type": "object", "properties": props })
    } else {
        json!({ "type": "object", "properties": props, "required": required })
    }
}

fn defs() -> Vec<(&'static str, &'static str, Value)> {
    let n = json!({ "type": "number" });
    let s = json!({ "type": "string" });
    let sa = json!({ "type": "array", "items": { "type": "string" } });
    vec![
        (
            "list_rank_trackers",
            "List Organic Rank Tracker reports with latest average position and top-10 counts.",
            obj(json!({}), &[]),
        ),
        (
            "get_rank_tracker",
            "Keyword positions, changes and URLs for a rank tracker.",
            obj(json!({ "id": n }), &["id"]),
        ),
        (
            "run_rank_tracker",
            "Start a new scan for a rank tracker.",
            obj(json!({ "id": n }), &["id"]),
        ),
        (
            "create_rank_tracker",
            "Create an Organic Rank Tracker.",
            obj(
                json!({ "domain": s, "keywords": sa, "location_code": n, "language_code": s, "name": s }),
                &["domain", "keywords"],
            ),
        ),
        (
            "list_gmb_trackers",
            "List Google Maps grid trackers with average rank and Share of Local Voice.",
            obj(json!({}), &[]),
        ),
        (
            "get_gmb_tracker",
            "Per-keyword grid results and competitors for a Maps tracker.",
            obj(json!({ "id": n }), &["id"]),
        ),
        (
            "list_llm_trackers",
            "List LLM Rank Trackers.",
            obj(json!({}), &[]),
        ),
        (
            "get_llm_tracker",
            "AI visibility metrics, competitors and citations for an LLM tracker.",
            obj(json!({ "id": n }), &["id"]),
        ),
        (
            "gsc_performance",
            "Search Console performance (daily totals, top queries, top pages) for a synced property.",
            obj(
                json!({ "property_id": n, "from": s, "to": s, "query": s, "page": s }),
                &["property_id"],
            ),
        ),
        (
            "gsc_cannibalization",
            "Queries where several pages of a property compete.",
            obj(
                json!({ "property_id": n, "from": s, "to": s }),
                &["property_id"],
            ),
        ),
        (
            "gsc_quick_wins",
            "Keywords ranking 4–20 with impressions (quick-win opportunities).",
            obj(json!({ "property_id": n, "days": n }), &["property_id"]),
        ),
        (
            "list_gsc_properties",
            "Search Console properties connected in SERP Whale.",
            obj(json!({}), &[]),
        ),
        (
            "keyword_metrics",
            "Search volume, CPC, difficulty and intent for keywords (DataForSEO).",
            obj(
                json!({ "keywords": sa, "location_code": n, "language_code": s }),
                &["keywords"],
            ),
        ),
        (
            "keyword_ideas",
            "Keyword suggestions for a seed keyword.",
            obj(
                json!({ "seed": s, "location_code": n, "language_code": s, "limit": n }),
                &["seed"],
            ),
        ),
        (
            "backlinks_summary",
            "Backlink profile summary for a domain.",
            obj(json!({ "target": s }), &["target"]),
        ),
        (
            "traffic_overview",
            "Estimated organic traffic and keyword counts for a domain.",
            obj(
                json!({ "target": s, "location_code": n, "language_code": s }),
                &["target"],
            ),
        ),
        (
            "content_gap",
            "Keywords competitors rank for that the target domain does not.",
            obj(
                json!({ "mine": s, "competitors": sa, "location_code": n }),
                &["mine", "competitors"],
            ),
        ),
        (
            "live_serp",
            "Top organic results for a keyword right now.",
            obj(
                json!({ "keyword": s, "location_code": n, "language_code": s, "depth": n }),
                &["keyword"],
            ),
        ),
        (
            "submit_indexnow",
            "Submit URLs to IndexNow (Bing, Yandex, Naver, Seznam, Yep).",
            obj(json!({ "urls": sa }), &["urls"]),
        ),
        (
            "list_reports",
            "Recent reports of any tool (clustering, SERP extractor, autocomplete, PAA, NAP, logs…).",
            obj(json!({ "tool": s }), &[]),
        ),
        (
            "send_email",
            "Send an email through the configured SMTP account.",
            obj(
                json!({ "to": s, "subject": s, "text": s }),
                &["to", "subject", "text"],
            ),
        ),
        (
            "whats_new",
            "What SERP Whale can do and how data flows.",
            obj(json!({}), &[]),
        ),
    ]
}

/// `{...a, ...b}`
fn spread(a: Value, b: Value) -> Value {
    let mut a = a;
    if let (Some(am), Value::Object(bm)) = (a.as_object_mut(), b) {
        am.extend(bm);
    }
    a
}

fn num_or(a: &Value, k: &str, d: f64) -> f64 {
    if a[k].is_null() {
        d
    } else {
        crate::js::number(&a[k])
    }
}

fn str_arg(a: &Value, k: &str, d: &str) -> String {
    str_or(&a[k], d)
}

fn take(v: &Value, n: usize) -> Value {
    json!(arr(v).iter().take(n).cloned().collect::<Vec<_>>())
}

fn last_n(v: &Value, n: usize) -> Value {
    let a = arr(v);
    json!(a[a.len().saturating_sub(n)..].to_vec())
}

async fn run_tool(name: &str, a: &Value) -> Result<Value> {
    let loc = |a: &Value| {
        (
            db::num(num_or(a, "location_code", 2840.0)),
            json!(str_arg(a, "language_code", "en")),
        )
    };
    Ok(match name {
        "list_rank_trackers" => {
            let mut out = Vec::new();
            for t in db::all(
                "SELECT id, name, domain, location_name, device, last_run_at FROM rank_trackers",
                [],
            )? {
                let last = db::get(
                    "SELECT id FROM rank_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1",
                    params![t["id"].as_i64()],
                )?;
                let agg = match last {
                    Some(l) => db::get("SELECT AVG(COALESCE(position,101)) avg, SUM(position<=10) top10, COUNT(*) kws FROM rank_results WHERE snapshot_id=?", params![l["id"].as_i64()])?.unwrap_or(json!({})),
                    None => json!({}),
                };
                out.push(spread(t, agg));
            }
            json!(out)
        }
        "get_rank_tracker" => {
            let o = rank_tracker::overview(crate::js::number(&a["id"]) as i64, None, None)?;
            let kws: Vec<Value> = arr(&o["rows"]).iter().map(|r| json!({ "keyword": r["keyword"], "position": r["position"], "diff": r["diff"], "url": r["url"], "volume": r["volume"], "serp_features": r["sf"] })).collect();
            json!({ "tracker": o["tracker"]["name"], "series": last_n(&o["series"], 30), "keywords": kws })
        }
        "run_rank_tracker" => {
            json!({ "snapshot": rank_tracker::run_tracker(crate::js::number(&a["id"]) as i64, None, "manual").await? })
        }
        "create_rank_tracker" => {
            let mut spec = json!({ "domain": str_arg(a, "domain", "undefined"), "keywords": a["keywords"], "location_code": db::num(num_or(a, "location_code", 2840.0)), "language_code": str_arg(a, "language_code", "en") });
            if !a["name"].is_null() {
                spec["name"] = a["name"].clone();
            }
            json!({ "id": rank_tracker::create_tracker(1, &spec)? })
        }
        "list_gmb_trackers" => {
            let mut out = Vec::new();
            for t in db::all(
                "SELECT id, name, business_name, last_run_at FROM gmb_trackers",
                [],
            )? {
                let last = db::get(
                    "SELECT id FROM gmb_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1",
                    params![t["id"].as_i64()],
                )?;
                let s = match last {
                    Some(l) => gmb_tracker::summarize(l["id"].as_i64().unwrap_or(0), None)?,
                    None => json!({}),
                };
                out.push(spread(t, s));
            }
            json!(out)
        }
        "get_gmb_tracker" => {
            let o = gmb_tracker::gmb_overview(crate::js::number(&a["id"]) as i64)?;
            let comps = match o.get("last").and_then(|l| l["id"].as_f64()) {
                Some(id) => take(&gmb_tracker::snapshot_competitors(id, None)?, 20),
                None => json!([]),
            };
            let mut m = serde_json::Map::new();
            m.insert("tracker".into(), o["tracker"]["name"].clone());
            m.insert("business".into(), o["tracker"]["business_name"].clone());
            crate::js::put(&mut m, "last", o.get("last").cloned());
            m.insert("perKeyword".into(), o["perKeyword"].clone());
            m.insert("competitors".into(), comps);
            Value::Object(m)
        }
        "list_llm_trackers" => json!(db::all(
            "SELECT id, name, brands, engines, last_run_at FROM llm_trackers",
            []
        )?),
        "get_llm_tracker" => {
            let o = llm_tracker::llm_overview(crate::js::number(&a["id"]) as i64)?;
            let mut m = serde_json::Map::new();
            crate::js::put(&mut m, "me", o.get("me").cloned());
            m.insert("competitors".into(), take(&o["stats"], 20));
            m.insert("terms".into(), o["termRows"].clone());
            m.insert("top_domains".into(), take(&o["domains"], 20));
            Value::Object(m)
        }
        "gsc_performance" => {
            let f = gsc::Filters {
                from: str_arg(a, "from", &days_ago_iso(28)),
                to: str_arg(a, "to", &days_ago_iso(2)),
                query: a["query"].as_str().map(str::to_string),
                page: a["page"].as_str().map(str::to_string),
                ..Default::default()
            };
            let p = gsc::performance(crate::js::number(&a["property_id"]) as i64, &f)?;
            json!({ "totals": p["totals"], "prevTotals": p["prevTotals"], "queries": take(&p["queries"], 100), "pages": take(&p["pages"], 100) })
        }
        "gsc_cannibalization" => take(
            &gsc::cannibalization(
                crate::js::number(&a["property_id"]) as i64,
                &str_arg(a, "from", &days_ago_iso(90)),
                &str_arg(a, "to", &days_ago_iso(2)),
                50.0,
            )?,
            100,
        ),
        "gsc_quick_wins" => json!(db::all(
            "SELECT query, page, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? GROUP BY query, page HAVING position BETWEEN 4 AND 20 AND impressions >= 50 ORDER BY impressions DESC LIMIT 200",
            params![
                crate::js::number(&a["property_id"]),
                days_ago_iso(num_or(a, "days", 28.0) as i64)
            ]
        )?),
        "list_gsc_properties" => json!(db::all(
            "SELECT id, site_url, last_sync FROM gsc_properties",
            []
        )?),
        "keyword_metrics" => {
            let kws: Vec<String> = arr(&a["keywords"]).iter().map(crate::js::string).collect();
            let (lc, lang) = loc(a);
            let (map, cost) = km::fetch(
                &kws,
                "labs",
                &Loc {
                    location_code: lc,
                    language_code: lang,
                    tool: Some("mcp"),
                    cache_sec: None,
                },
            )
            .await?;
            json!({ "cost": db::num(cost), "keywords": map.into_iter().map(|(_, v)| v).collect::<Vec<_>>() })
        }
        "keyword_ideas" => {
            let limit = num_or(a, "limit", 100.0);
            let args = keywords::ExploreArgs {
                seed: str_arg(a, "seed", "undefined"),
                mode: "suggestions".into(),
                engine: "google".into(),
                location_code: num_or(a, "location_code", 2840.0),
                language_code: str_arg(a, "language_code", "en"),
                limit,
            };
            let r = keywords::explore(&args).await?;
            json!({ "cost": r["cost"], "keywords": take(&r["rows"], if limit > 0.0 { limit as usize } else { 0 }) })
        }
        "backlinks_summary" => {
            let r = competitors::backlinks_summary(&str_arg(a, "target", "undefined"), json!(true))
                .await?;
            json!({ "summary": r["summary"], "cost": r["cost"] })
        }
        "traffic_overview" => {
            competitors::traffic_overview(&str_arg(a, "target", "undefined"), &loc(a)).await?
        }
        "content_gap" => {
            let r = competitors::content_gap(
                &str_arg(a, "mine", "undefined"),
                arr(&a["competitors"]),
                &(db::num(num_or(a, "location_code", 2840.0)), json!("en")),
                "missing",
                json!(200),
            )
            .await?;
            json!({ "cost": r["cost"], "keywords": take(&r["rows"], 200) })
        }
        "live_serp" => {
            let depth = num_or(a, "depth", 10.0);
            let o = SerpOptions {
                location_code: Some(num_or(a, "location_code", 2840.0) as i64),
                language_code: Some(str_arg(a, "language_code", "en")),
                depth: Some(depth as i64),
                tool: Some("mcp".into()),
                cache_sec: Some(3600),
                ..Default::default()
            };
            let s = serp::fetch(&str_arg(a, "keyword", "undefined"), &o).await?;
            let organic: Vec<Value> = s
                .organic()
                .take(if depth > 0.0 { depth as usize } else { 0 })
                .map(|i| i.to_json())
                .collect();
            json!({ "features": s.features, "organic": organic, "paa": s.paa.iter().map(|p| p["question"].clone()).collect::<Vec<_>>(), "cost": db::num(s.cost) })
        }
        "submit_indexnow" => {
            let base = settings::get("report_domain", "http://localhost:3000");
            let r = dfs::http()
                .post(format!("{base}/api/indexnow"))
                .header("content-type", "application/json")
                .body(json!({ "urls": a["urls"] }).to_string())
                .send()
                .await?;
            r.json().await?
        }
        "list_reports" => {
            let rows = if crate::util::truthy(&a["tool"]) {
                db::all(
                    "SELECT id, tool, name, status, summary, cost, created_at FROM reports WHERE tool=? ORDER BY created_at DESC LIMIT 50",
                    params![crate::js::string(&a["tool"])],
                )?
            } else {
                db::all(
                    "SELECT id, tool, name, status, summary, cost, created_at FROM reports  ORDER BY created_at DESC LIMIT 50",
                    [],
                )?
            };
            json!(
                rows.into_iter()
                    .map(|mut r| {
                        r["summary"] = db::j(&r["summary"], json!({}));
                        r
                    })
                    .collect::<Vec<_>>()
            )
        }
        "send_email" => {
            automations::send_email(
                &str_arg(a, "to", "undefined"),
                &str_arg(a, "subject", "undefined"),
                &str_arg(a, "text", "undefined"),
            )
            .await?;
            json!({ "ok": true })
        }
        "whats_new" => {
            json!({ "tools": defs().iter().map(|d| d.0).collect::<Vec<_>>(), "note": "All data lives in the local SQLite database; DataForSEO calls are charged to your own account." })
        }
        _ => return Err(anyhow!("Unknown tool")),
    })
}

fn authorized(h: &HeaderMap) -> bool {
    let pw = settings::get_or_empty("app_password");
    if pw.is_empty() {
        return true;
    }
    let header = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if header == format!("Bearer {pw}") {
        return true;
    }
    let token = header.strip_prefix("Bearer ").unwrap_or("");
    !token.is_empty()
        && db::get(
            "SELECT token FROM team_members WHERE token=?",
            params![token],
        )
        .ok()
        .flatten()
        .is_some()
}

async fn info() -> Response {
    let tools: Vec<Value> = defs()
        .iter()
        .map(|(n, d, _)| json!({ "name": n, "description": d }))
        .collect();
    Json(json!({ "name": "serpwhale", "version": "1.0.0", "transport": "streamable-http", "tools": tools })).into_response()
}

async fn rpc(headers: HeaderMap, body: Bytes) -> Response {
    if !authorized(&headers) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response();
    };
    let id = or(&msg["id"], &Value::Null).clone();
    let reply = |result: Value| {
        Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
    };
    let err = |code: i64, message: String| {
        Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
            .into_response()
    };
    let method = str_or(&msg["method"], "undefined");
    match method.as_str() {
        "initialize" => reply(
            json!({ "protocolVersion": "2025-03-26", "capabilities": { "tools": {} }, "serverInfo": { "name": "serpwhale", "version": "1.0.0" } }),
        ),
        "notifications/initialized" | "ping" => reply(json!({})),
        "tools/list" => reply(
            json!({ "tools": defs().into_iter().map(|(name, description, input)| json!({ "name": name, "description": description, "inputSchema": input })).collect::<Vec<_>>() }),
        ),
        "tools/call" => {
            let name = str_or(&msg["params"]["name"], "undefined");
            if !defs().iter().any(|d| d.0 == name) {
                return err(-32601, "Unknown tool".into());
            }
            let args = or(&msg["params"]["arguments"], &json!({})).clone();
            match run_tool(&name, &args).await {
                Ok(out) => {
                    let _ = db::run(
                        "INSERT INTO activity_log (member, action, detail) VALUES (?,?,?)",
                        params!["mcp", "tools/call", name],
                    );
                    let text = crate::tools::keywords::slice16(
                        &serde_json::to_string_pretty(&out).unwrap_or_default(),
                        200000,
                    );
                    reply(json!({ "content": [{ "type": "text", "text": text }] }))
                }
                Err(e) => reply(
                    json!({ "content": [{ "type": "text", "text": format!("Error: {e}") }], "isError": true }),
                ),
            }
        }
        other => err(-32601, format!("Method not supported: {other}")),
    }
}
