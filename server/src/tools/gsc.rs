//! Port of src/lib/tools/gsc.ts and the routes gsc/properties, gsc/[id], gsc/tests, gsc/trackers, ga4,
//! service-accounts.

use crate::api::{ApiResult, Req, ok};
use crate::google::{SCOPE_GA4, SCOPE_GSC, SCOPE_GSC_FULL, SCOPE_INDEXING, gapi};
use crate::js::{arr, fixed_num, number_to_string, or, str_or};
use crate::routes::core::id_of;
use crate::tools::content::encode_uri_component;
use crate::tools::serp_tools::embed_cached;
use crate::util::{days_ago_iso, p_map};
use crate::{cluster, db, scheduler, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::extract::Path;
use axum::routing::get;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub fn router() -> Router {
    Router::new()
        .route(
            "/api/gsc/properties",
            get(props_get).post(props_post).delete(props_delete),
        )
        .route(
            "/api/gsc/tests",
            get(tests_get)
                .post(tests_post)
                .patch(tests_patch)
                .delete(tests_delete),
        )
        .route(
            "/api/gsc/trackers",
            get(trackers_get)
                .post(trackers_post)
                .patch(trackers_patch)
                .delete(trackers_delete),
        )
        .route("/api/gsc/{id}", get(gsc_get).post(gsc_post))
        .route("/api/ga4", get(ga4_get).post(ga4_post).delete(ga4_delete))
        .route(
            "/api/service-accounts",
            get(sa_get).post(sa_post).delete(sa_delete),
        )
}

pub fn init() {
    scheduler::register_job("gsc", || Box::pin(async { sync_due_properties() }));
}

fn ms_of(date: &str) -> Option<i64> {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .map(|d| d.and_utc().timestamp_millis())
}

/// `Math.round((Date.now() - new Date(date)) / 86400000)`
fn days_since(date: &str) -> Result<i64> {
    let t = ms_of(date).ok_or_else(|| anyhow!("Invalid time value"))?;
    Ok(((chrono::Utc::now().timestamp_millis() - t) as f64 / 86400000.0 + 0.5).floor() as i64)
}

pub fn get_property(id: i64) -> Result<Option<Value>> {
    db::get("SELECT * FROM gsc_properties WHERE id=?", params![id])
}

pub async fn sync_property(
    id: i64,
    from: Option<String>,
    to: Option<String>,
    full: bool,
) -> Result<Value> {
    let p = get_property(id)?.ok_or_else(|| anyhow!("Property not found"))?;
    let last = db::text(
        "SELECT MAX(date) d FROM gsc_rows WHERE property_id=?",
        params![id],
    )?;
    let from = from.unwrap_or_else(|| {
        if full || last.is_none() {
            days_ago_iso(480)
        } else {
            last.clone().unwrap_or_default()
        }
    });
    let to = to.unwrap_or_else(|| days_ago_iso(2));
    if from > to {
        return Ok(json!({ "rows": 0, "from": from, "to": to }));
    }
    let site = encode_uri_component(&str_or(&p["site_url"], ""));
    let sa = p["service_account_id"].as_i64().unwrap_or(0);
    let (Some(start), Some(end)) = (ms_of(&from), ms_of(&to)) else {
        bail!("Invalid time value")
    };
    let day = 86400000i64;
    let fmt = |ms: i64| {
        chrono::DateTime::from_timestamp_millis(ms)
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default()
    };
    let mut total = 0usize;
    let mut d = start;
    while d <= end {
        let e = end.min(d + 29 * day);
        let mut start_row = 0;
        loop {
            let body = json!({ "startDate": fmt(d), "endDate": fmt(e), "dimensions": ["date", "query", "page"], "rowLimit": 25000, "startRow": start_row, "dataState": "final" });
            let r = gapi(
                sa,
                SCOPE_GSC,
                &format!(
                    "https://www.googleapis.com/webmasters/v3/sites/{site}/searchAnalytics/query"
                ),
                None,
                Some(&body),
            )
            .await?;
            let rows = arr(&r["rows"]).to_vec();
            db::tx(|t| {
                let mut st = t.prepare_cached("INSERT OR REPLACE INTO gsc_rows (property_id, date, query, page, country, device, clicks, impressions, ctr, position) VALUES (?,?,?,?,?,?,?,?,?,?)")?;
                for row in &rows {
                    let k = &row["keys"];
                    st.execute(params![
                        id,
                        db::sql(&k[0]),
                        db::sql(&k[1]),
                        db::sql(&k[2]),
                        "",
                        "",
                        db::sql(&row["clicks"]),
                        db::sql(&row["impressions"]),
                        db::sql(&row["ctr"]),
                        db::sql(&row["position"])
                    ])?;
                }
                Ok(())
            })?;
            total += rows.len();
            if rows.len() < 25000 {
                break;
            }
            start_row += 25000;
        }
        d += 30 * day;
    }
    db::run(
        "UPDATE gsc_properties SET last_sync=? WHERE id=?",
        params![db::now_iso(), id],
    )?;
    db::log(
        "gsc",
        id,
        &format!("Synced {total} rows {from} → {to}"),
        "info",
    );
    Ok(json!({ "rows": total, "from": from, "to": to }))
}

pub fn sync_due_properties() -> Result<()> {
    for r in db::all(
        "SELECT id FROM gsc_properties WHERE last_sync IS NULL OR last_sync < datetime('now','-1 day')",
        [],
    )? {
        let id = r["id"].as_i64().unwrap_or(0);
        tokio::spawn(async move {
            if let Err(e) = sync_property(id, None, None, false).await {
                db::log("gsc", id, &format!("Auto-sync failed: {e}"), "error");
            }
        });
    }
    Ok(())
}

#[derive(Default, Clone)]
pub struct Filters {
    pub from: String,
    pub to: String,
    pub query: Option<String>,
    pub query_mode: Option<String>,
    pub page: Option<String>,
    pub page_mode: Option<String>,
    pub min_impressions: f64,
    pub pos_min: f64,
    pub pos_max: f64,
}

fn where_clause(pid: i64, f: &Filters) -> (String, Vec<rusqlite::types::Value>) {
    let mut parts = vec![
        "property_id = ?".to_string(),
        "date >= ?".into(),
        "date <= ?".into(),
    ];
    let mut args: Vec<rusqlite::types::Value> =
        vec![pid.into(), f.from.clone().into(), f.to.clone().into()];
    let mut add = |col: &str, v: &Option<String>, mode: &Option<String>| {
        let Some(v) = v.as_ref().filter(|s| !s.is_empty()) else {
            return;
        };
        match mode.as_deref() {
            Some("regex") => {
                parts.push(format!("{col} REGEXP ?"));
                args.push(v.clone().into());
            }
            Some("exact") => {
                parts.push(format!("{col} = ?"));
                args.push(v.clone().into());
            }
            Some("not_contains") => {
                parts.push(format!("{col} NOT LIKE ?"));
                args.push(format!("%{v}%").into());
            }
            _ => {
                parts.push(format!("{col} LIKE ?"));
                args.push(format!("%{v}%").into());
            }
        }
    };
    add("query", &f.query, &f.query_mode);
    add("page", &f.page, &f.page_mode);
    (parts.join(" AND "), args)
}

const AGG: &str = "SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position";

pub fn performance(pid: i64, f: &Filters) -> Result<Value> {
    let (w, args) = where_clause(pid, f);
    let p = || rusqlite::params_from_iter(args.clone());
    let having = if f.min_impressions != 0.0 && !f.min_impressions.is_nan() {
        format!(
            " HAVING SUM(impressions) >= {}",
            number_to_string(f.min_impressions)
        )
    } else {
        String::new()
    };
    let pos_h = if f.pos_min != 0.0 || f.pos_max != 0.0 {
        let a = if f.pos_min != 0.0 {
            format!(
                "SUM(position*impressions)/SUM(impressions) >= {}",
                number_to_string(f.pos_min)
            )
        } else {
            "1=1".into()
        };
        let b = if f.pos_max != 0.0 {
            format!(
                "SUM(position*impressions)/SUM(impressions) <= {}",
                number_to_string(f.pos_max)
            )
        } else {
            "1=1".into()
        };
        format!(
            "{} {a} AND {b}",
            if having.is_empty() { " HAVING" } else { " AND" }
        )
    } else {
        String::new()
    };
    let daily = db::all(
        &format!("SELECT date, {AGG} FROM gsc_rows WHERE {w} GROUP BY date ORDER BY date"),
        p(),
    )?;
    let totals = db::get(
        &format!(
            "SELECT {AGG}, COUNT(DISTINCT query) queries, COUNT(DISTINCT page) pages FROM gsc_rows WHERE {w}"
        ),
        p(),
    )?;
    let queries = db::all(
        &format!(
            "SELECT query, {AGG}, COUNT(DISTINCT page) pages FROM gsc_rows WHERE {w} GROUP BY query{having}{pos_h} ORDER BY clicks DESC LIMIT 5000"
        ),
        p(),
    )?;
    let pages = db::all(
        &format!(
            "SELECT page, {AGG}, COUNT(DISTINCT query) queries FROM gsc_rows WHERE {w} GROUP BY page{having} ORDER BY clicks DESC LIMIT 5000"
        ),
        p(),
    )?;
    let span = ((ms_of(&f.to).unwrap_or(0) - ms_of(&f.from).unwrap_or(0)) as f64 / 86400000.0 + 1.0)
        as i64;
    let back = days_since(&f.from)?;
    let pf = Filters {
        from: days_ago_iso(back + span),
        to: days_ago_iso(back + 1),
        ..f.clone()
    };
    let (pw, pargs) = where_clause(pid, &pf);
    let pp = || rusqlite::params_from_iter(pargs.clone());
    let prev_totals = db::get(&format!("SELECT {AGG} FROM gsc_rows WHERE {pw}"), pp())?;
    let prev: HashMap<String, Value> = db::all(&format!("SELECT query, SUM(clicks) clicks, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE {pw} GROUP BY query"), pp())?
        .into_iter()
        .map(|r| (str_or(&r["query"], ""), r))
        .collect();
    let queries: Vec<Value> = queries
        .into_iter()
        .map(|mut q| {
            let pv = prev.get(&str_or(&q["query"], ""));
            q["prev_clicks"] = pv.map(|r| r["clicks"].clone()).unwrap_or(Value::Null);
            q["prev_position"] = pv.map(|r| r["position"].clone()).unwrap_or(Value::Null);
            q
        })
        .collect();
    let annotations = db::all(
        "SELECT * FROM annotations WHERE owner_type='gsc' AND owner_id=? ORDER BY date",
        params![pid],
    )?;
    Ok(
        json!({ "daily": daily, "totals": totals, "prevTotals": prev_totals, "queries": queries, "pages": pages, "annotations": annotations }),
    )
}

pub fn cannibalization(pid: i64, from: &str, to: &str, min_impressions: f64) -> Result<Value> {
    let rows = db::all(
        "SELECT query, page, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position, COUNT(DISTINCT date) days FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY query, page HAVING SUM(impressions) >= 5",
        params![pid, from, to],
    )?;
    let mut by_q: Vec<(String, Vec<Value>)> = Vec::new();
    for r in rows {
        let q = str_or(&r["query"], "");
        match by_q.iter_mut().find(|x| x.0 == q) {
            Some(x) => x.1.push(r),
            None => by_q.push((q, vec![r])),
        }
    }
    let mut out: Vec<(f64, Value)> = Vec::new();
    for (query, ps) in by_q {
        if ps.len() < 2 {
            continue;
        }
        let imp: f64 = ps
            .iter()
            .map(|p| crate::js::number(&p["impressions"]))
            .sum();
        if imp < min_impressions {
            continue;
        }
        let mut pages: Vec<(f64, Value)> = ps
            .iter()
            .map(|p| {
                let i = crate::js::number(&p["impressions"]);
                (i, json!({ "page": p["page"], "clicks": p["clicks"], "impressions": p["impressions"], "position": fixed_num(crate::js::number(&p["position"]), 1), "share": db::num(i / imp) }))
            })
            .collect();
        pages.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        let second = pages[1].0 / imp;
        if second < 0.1 {
            continue;
        }
        let severity: f64 = crate::js::to_fixed(second * imp, 0).parse().unwrap_or(0.0);
        let clicks: f64 = ps.iter().map(|p| crate::js::number(&p["clicks"])).sum();
        out.push((severity, json!({ "query": query, "impressions": db::num(imp), "clicks": db::num(clicks), "pages": pages.into_iter().map(|p| p.1).collect::<Vec<_>>(), "severity": db::num(severity) })));
    }
    out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(Value::Array(out.into_iter().map(|x| x.1).collect()))
}

fn property_or_fail(pid: i64) -> Result<Value> {
    get_property(pid)?.ok_or_else(|| {
        anyhow!("Cannot read properties of undefined (reading 'service_account_id')")
    })
}

pub async fn inspect(pid: i64, urls: &[Value]) -> Result<Value> {
    let p = property_or_fail(pid)?;
    let sa = p["service_account_id"].as_i64().unwrap_or(0);
    let mut out = Vec::new();
    for url in urls.iter().take(2000).map(crate::js::string) {
        let body = json!({ "inspectionUrl": url, "siteUrl": p["site_url"] });
        match gapi(
            sa,
            SCOPE_GSC,
            "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
            None,
            Some(&body),
        )
        .await
        {
            Ok(r) => {
                let s = &r["inspectionResult"]["indexStatusResult"];
                db::run(
                    "INSERT OR REPLACE INTO gsc_inspections (property_id, url, verdict, coverage_state, indexing_state, last_crawl, robots, canonical_google, canonical_user, raw, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                    params![
                        pid,
                        url,
                        db::sql(&s["verdict"]),
                        db::sql(&s["coverageState"]),
                        db::sql(&s["indexingState"]),
                        db::sql(&s["lastCrawlTime"]),
                        db::sql(&s["robotsTxtState"]),
                        db::sql(&s["googleCanonical"]),
                        db::sql(&s["userCanonical"]),
                        r["inspectionResult"].to_string(),
                        db::now_iso()
                    ],
                )?;
                let mut m = Map::new();
                m.insert("url".into(), json!(url));
                if let Some(o) = s.as_object() {
                    m.extend(o.clone());
                }
                out.push(Value::Object(m));
            }
            Err(e) => {
                db::run(
                    "INSERT OR REPLACE INTO gsc_inspections (property_id, url, verdict, coverage_state, raw, checked_at) VALUES (?,?,?,?,?,?)",
                    params![pid, url, "ERROR", e.to_string(), "{}", db::now_iso()],
                )?;
                out.push(json!({ "url": url, "verdict": "ERROR", "coverageState": e.to_string() }));
            }
        }
    }
    Ok(Value::Array(out))
}

pub async fn submit_indexing(sa: i64, urls: &[Value], kind: &str, ws: i64) -> Result<Value> {
    let mut out = Vec::new();
    for url in urls.iter().map(crate::js::string) {
        match gapi(
            sa,
            SCOPE_INDEXING,
            "https://indexing.googleapis.com/v3/urlNotifications:publish",
            None,
            Some(&json!({ "url": url, "type": kind })),
        )
        .await
        {
            Ok(r) => {
                let s = r.to_string();
                out.push(json!({ "url": url, "status": "ok", "response": crate::tools::keywords::slice16(&s, 300) }));
                db::run(
                    "INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)",
                    params![
                        ws,
                        "google",
                        url,
                        kind,
                        "ok",
                        crate::tools::keywords::slice16(&s, 500)
                    ],
                )?;
            }
            Err(e) => {
                out.push(json!({ "url": url, "status": "error", "response": e.to_string() }));
                db::run(
                    "INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)",
                    params![ws, "google", url, kind, "error", e.to_string()],
                )?;
            }
        }
    }
    Ok(Value::Array(out))
}

pub async fn topic_clusters(
    pid: i64,
    ws: i64,
    from: &str,
    to: &str,
    threshold: f64,
) -> Result<Value> {
    let rows = db::all(
        "SELECT query, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY query ORDER BY impressions DESC LIMIT ?",
        params![pid, from, to, 1500],
    )?;
    let qs: Vec<String> = rows.iter().map(|r| str_or(&r["query"], "")).collect();
    let vecs = embed_cached(ws, &qs, None).await?;
    let items: Vec<(String, Vec<f64>)> = qs
        .iter()
        .filter_map(|q| {
            vecs.get(q)
                .filter(|v| !v.is_empty())
                .map(|v| (q.clone(), v.clone()))
        })
        .collect();
    let by: HashMap<String, &Value> = rows.iter().map(|r| (str_or(&r["query"], ""), r)).collect();
    let n = |v: &Value, k: &str| crate::js::number(&v[k]);
    let mut out: Vec<(f64, Value)> = cluster::cluster_vectors(&items, threshold)
        .into_iter()
        .enumerate()
        .map(|(i, (leader, members))| {
            let ms: Vec<&Value> = members.iter().filter_map(|(k, _)| by.get(k).copied()).collect();
            let imp: f64 = ms.iter().map(|r| n(r, "impressions")).sum();
            let pos = ms.iter().map(|r| n(r, "position") * n(r, "impressions")).sum::<f64>() / imp.max(1.0);
            let list: Vec<Value> = ms.iter().map(|r| json!({ "query": r["query"], "clicks": r["clicks"], "impressions": r["impressions"], "position": fixed_num(n(r, "position"), 1) })).collect();
            (imp, json!({ "id": i, "topic": leader, "queries": ms.len(), "clicks": db::num(ms.iter().map(|r| n(r, "clicks")).sum()), "impressions": db::num(imp), "position": fixed_num(pos, 1), "members": list }))
        })
        .collect();
    out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(Value::Array(out.into_iter().map(|x| x.1).collect()))
}

/* ---------------- SEO tests ---------------- */

pub fn test_result(t: &Value) -> Result<Value> {
    let c = db::j(&t["config"], json!({}));
    let pid = t["property_id"].as_i64().unwrap_or(0);
    let start = str_or(&t["start_date"], "");
    let end = if t["end_date"].is_null() {
        days_ago_iso(2)
    } else {
        crate::js::string(&t["end_date"])
    };
    let days = ((ms_of(&end).unwrap_or(0) - ms_of(&start).unwrap_or(0)) as f64 / 86400000.0 + 0.5)
        .floor()
        .max(-1.0) as i64
        + 1;
    let days = days.max(1);
    let bdays = if c["baseline_days"].is_null() {
        days
    } else {
        crate::js::number(&c["baseline_days"]) as i64
    };
    let back = days_since(&start)?;
    let (b_from, b_to) = (days_ago_iso(back + bdays), days_ago_iso(back + 1));
    let pages_of = |k: &str| -> Vec<Value> { arr(&c[k]).to_vec() };
    let agg = |pages: &[Value], from: &str, to: &str| -> Result<Value> {
        if pages.is_empty() {
            return Ok(json!({ "clicks": 0, "impressions": 0, "ctr": 0, "position": 0 }));
        }
        let mut p: Vec<rusqlite::types::Value> =
            vec![pid.into(), from.to_string().into(), to.to_string().into()];
        p.extend(pages.iter().map(db::sql));
        Ok(db::get(
            &format!("SELECT COALESCE(SUM(clicks),0) clicks, COALESCE(SUM(impressions),0) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND page IN ({})", vec!["?"; pages.len()].join(",")),
            rusqlite::params_from_iter(p),
        )?
        .unwrap_or(Value::Null))
    };
    let daily = |pages: &[Value], from: &str, to: &str| -> Result<Value> {
        if pages.is_empty() {
            return Ok(json!([]));
        }
        let mut p: Vec<rusqlite::types::Value> =
            vec![pid.into(), from.to_string().into(), to.to_string().into()];
        p.extend(pages.iter().map(db::sql));
        Ok(json!(db::all(
            &format!(
                "SELECT date, SUM(clicks) clicks, SUM(impressions) impressions FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND page IN ({}) GROUP BY date ORDER BY date",
                vec!["?"; pages.len()].join(",")
            ),
            rusqlite::params_from_iter(p),
        )?))
    };
    let n = |v: &Value, k: &str| crate::js::number(&v[k]);
    let pct = |a: f64, b: f64| {
        if b != 0.0 && !b.is_nan() {
            fixed_num((a - b) / b * 100.0, 1)
        } else {
            Value::Null
        }
    };
    let periods = json!({ "baseline": [b_from, b_to], "test": [start, end] });
    let pos_change = |before: &Value, after: &Value| {
        if n(before, "position") != 0.0 && !n(before, "position").is_nan() {
            fixed_num(n(after, "position") - n(before, "position"), 2)
        } else {
            Value::Null
        }
    };
    match t["type"].as_str() {
        Some("time") => {
            let pages = pages_of("pages");
            let (before, after) = (agg(&pages, &b_from, &b_to)?, agg(&pages, &start, &end)?);
            Ok(json!({
                "before": before, "after": after,
                "change": { "clicks": pct(n(&after, "clicks"), n(&before, "clicks")), "impressions": pct(n(&after, "impressions"), n(&before, "impressions")), "ctr": pct(n(&after, "ctr"), n(&before, "ctr")), "position": pos_change(&before, &after) },
                "series": daily(&pages, &b_from, &end)?, "periods": periods,
            }))
        }
        Some("url_switch") => {
            let (fp, tp) = (pages_of("from_pages"), pages_of("to_pages"));
            let (before, after, old) = (
                agg(&fp, &b_from, &b_to)?,
                agg(&tp, &start, &end)?,
                agg(&fp, &start, &end)?,
            );
            let both: Vec<Value> = fp.iter().chain(tp.iter()).cloned().collect();
            Ok(json!({
                "before": before, "after": after, "old_after": old,
                "change": {
                    "clicks": pct(n(&after, "clicks") + n(&old, "clicks"), n(&before, "clicks")), "impressions": pct(n(&after, "impressions") + n(&old, "impressions"), n(&before, "impressions")),
                    "ctr": pct(n(&after, "ctr"), n(&before, "ctr")), "position": pos_change(&before, &after),
                },
                "series": daily(&both, &b_from, &end)?, "periods": periods,
            }))
        }
        _ => {
            let (control, variant) = (pages_of("control"), pages_of("variant"));
            let (cb, ca, vb, va) = (
                agg(&control, &b_from, &b_to)?,
                agg(&control, &start, &end)?,
                agg(&variant, &b_from, &b_to)?,
                agg(&variant, &start, &end)?,
            );
            let uplift = |k: &str| {
                let (vbv, vav, cbv, cav) = (n(&vb, k), n(&va, k), n(&cb, k), n(&ca, k));
                if vbv != 0.0 && cbv != 0.0 {
                    fixed_num((vav / vbv - cav / cbv) * 100.0, 1)
                } else {
                    Value::Null
                }
            };
            Ok(json!({
                "control": { "before": cb, "after": ca }, "variant": { "before": vb, "after": va }, "uplift": { "clicks": uplift("clicks"), "impressions": uplift("impressions") },
                "series": daily(&variant, &b_from, &end)?, "control_series": daily(&control, &b_from, &end)?, "periods": periods,
            }))
        }
    }
}

/* ---------------- GSC rank tracker ---------------- */

pub fn gsc_tracker_data(id: i64, from: &str, to: &str) -> Result<Value> {
    let t = db::get("SELECT * FROM gsc_trackers WHERE id=?", params![id])?
        .ok_or_else(|| anyhow!("Tracker not found"))?;
    let kws: Vec<Value> = arr(&db::j(&t["keywords"], json!([]))).to_vec();
    let pid = t["property_id"].as_i64().unwrap_or(0);
    let marks = vec!["?"; kws.len()].join(",");
    let params_with = || {
        let mut p: Vec<rusqlite::types::Value> =
            vec![pid.into(), from.to_string().into(), to.to_string().into()];
        p.extend(kws.iter().map(db::sql));
        rusqlite::params_from_iter(p)
    };
    let rows = if kws.is_empty() {
        vec![]
    } else {
        db::all(
            &format!(
                "SELECT query, date, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND query IN ({marks}) GROUP BY query, date ORDER BY date"
            ),
            params_with(),
        )?
    };
    let mut page_of: HashMap<String, Value> = HashMap::new();
    if !kws.is_empty() {
        for r in db::all(
            &format!(
                "SELECT query, page, SUM(impressions) imp FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND query IN ({marks}) GROUP BY query, page ORDER BY imp DESC"
            ),
            params_with(),
        )? {
            page_of
                .entry(str_or(&r["query"], ""))
                .or_insert(r["page"].clone());
        }
    }
    let n = |v: &Value, k: &str| crate::js::number(&v[k]);
    let avg = |s: &[&Value]| -> Option<f64> {
        if s.is_empty() {
            None
        } else {
            Some(
                s.iter()
                    .map(|b| n(b, "position") * n(b, "impressions"))
                    .sum::<f64>()
                    / s.iter().map(|b| n(b, "impressions")).sum::<f64>().max(1.0),
            )
        }
    };
    let fx = |v: Option<f64>| v.map(|x| fixed_num(x, 1)).unwrap_or(Value::Null);
    let keywords: Vec<Value> = kws
        .iter()
        .map(|k| {
            let s: Vec<&Value> = rows.iter().filter(|r| &r["query"] == k).collect();
            let len = s.len();
            let last7 = &s[len.saturating_sub(7)..];
            let prev7 = &s[len.saturating_sub(14)..len.saturating_sub(7)];
            let first = &s[..len.min(7)];
            let series: Vec<Value> = s.iter().map(|x| json!({ "date": x["date"], "position": fixed_num(n(x, "position"), 1), "clicks": x["clicks"] })).collect();
            json!({
                "keyword": k, "position": fx(avg(last7)), "prev_position": fx(avg(prev7)), "start_position": fx(avg(first)),
                "clicks": db::num(s.iter().map(|b| n(b, "clicks")).sum()), "impressions": db::num(s.iter().map(|b| n(b, "impressions")).sum()),
                "page": page_of.get(&crate::js::string(k)).cloned().unwrap_or(Value::Null), "series": series, "seen": len > 0,
            })
        })
        .collect();
    let mut dates: Vec<String> = rows.iter().map(|r| str_or(&r["date"], "")).collect();
    dates.sort();
    dates.dedup();
    let series: Vec<Value> = dates
        .iter()
        .map(|d| {
            let day: Vec<&Value> = rows.iter().filter(|r| r["date"] == d.as_str()).collect();
            let imp: f64 = day.iter().map(|r| n(r, "impressions")).sum();
            let at = |limit: f64| keywords.iter().filter(|k| arr(&k["series"]).iter().find(|y| y["date"] == d.as_str()).is_some_and(|x| n(x, "position") <= limit)).count();
            json!({
                "date": d, "avg_position": fixed_num(day.iter().map(|r| n(r, "position") * n(r, "impressions")).sum::<f64>() / imp.max(1.0), 2),
                "clicks": db::num(day.iter().map(|r| n(r, "clicks")).sum()), "impressions": db::num(imp), "top3": at(3.0), "top10": at(10.0),
            })
        })
        .collect();
    let mut tracker = t.clone();
    tracker["keywords"] = json!(kws);
    tracker["tags"] = db::j(&t["tags"], json!([]));
    Ok(json!({ "tracker": tracker, "keywords": keywords, "series": series }))
}

/* ---------------- internal links ---------------- */

pub async fn internal_link_suggestions(
    pid: i64,
    from: &str,
    to: &str,
    sitemap_urls: &[String],
) -> Result<Value> {
    let targets = db::all(
        "SELECT page, query, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY page, query HAVING position BETWEEN 4 AND 20 AND impressions >= 20 ORDER BY impressions DESC LIMIT 300",
        params![pid, from, to],
    )?;
    let mut by_page: Vec<(String, Vec<Value>)> = Vec::new();
    for t in &targets {
        let page = str_or(&t["page"], "");
        let ix = match by_page.iter().position(|x| x.0 == page) {
            Some(i) => i,
            None => {
                by_page.push((page.clone(), vec![]));
                by_page.len() - 1
            }
        };
        if by_page[ix].1.len() < 5 {
            by_page[ix].1.push(json!({ "query": t["query"], "impressions": t["impressions"], "position": fixed_num(crate::js::number(&t["position"]), 1) }));
        }
    }
    let sources: Vec<String> = sitemap_urls.iter().take(150).cloned().collect();
    let crawled: Arc<Mutex<Vec<(String, Vec<String>, Vec<String>)>>> = Arc::default();
    p_map(sources.clone(), 6, |u, _| {
        let crawled = crawled.clone();
        async move {
            let res = async {
                let r = crate::dfs::http()
                    .get(&u)
                    .header("user-agent", "Mozilla/5.0 SERPWhale")
                    .timeout(Duration::from_secs(15))
                    .send()
                    .await?;
                Ok::<_, anyhow::Error>(r.text().await?)
            }
            .await;
            let Ok(html) = res else { return };
            let (links, sentences) = crawl_page(&u, &html);
            crawled
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((u, links, sentences));
        }
    })
    .await;
    let crawled = crawled.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut inbound: HashMap<String, i64> = HashMap::new();
    for (_, links, _) in &crawled {
        for l in links {
            *inbound.entry(l.clone()).or_insert(0) += 1;
        }
    }
    let norm = |u: &str| u.strip_suffix('/').unwrap_or(u).to_string();
    let mut suggestions: Vec<(i64, f64, Value)> = Vec::new();
    for (page, queries) in &by_page {
        for (url, links, sentences) in &crawled {
            if norm(url) == norm(page) || links.iter().any(|l| norm(l) == norm(page)) {
                continue;
            }
            for q in queries {
                let qs = str_or(&q["query"], "").to_lowercase();
                if let Some(sent) = sentences.iter().find(|s| s.to_lowercase().contains(&qs)) {
                    let inb = inbound.get(page).copied().unwrap_or(0);
                    let imp = crate::js::number(&q["impressions"]);
                    suggestions.push((inb, imp, json!({ "target": page, "source": url, "query": q["query"], "sentence": sent, "anchor": q["query"], "inbound": inb, "impressions": q["impressions"], "position": q["position"] })));
                    break;
                }
            }
        }
    }
    suggestions.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then(b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    let orphans: Vec<&String> = sources
        .iter()
        .filter(|u| inbound.get(*u).copied().unwrap_or(0) == 0)
        .take(200)
        .collect();
    Ok(
        json!({ "suggestions": suggestions.into_iter().take(500).map(|x| x.2).collect::<Vec<_>>(), "orphans": orphans, "crawled": crawled.len(), "targets": by_page.len() }),
    )
}

/// Links (absolute, without #fragment) and candidate sentences of a crawled page.
fn crawl_page(url: &str, html: &str) -> (Vec<String>, Vec<String>) {
    use scraper::{Html, Selector};
    let doc = Html::parse_document(html);
    let sel = |s: &str| Selector::parse(s).expect("static selector");
    let base = url::Url::parse(url).ok();
    let mut links = Vec::new();
    for a in doc.select(&sel("a[href]")) {
        if let Some(h) = base
            .as_ref()
            .and_then(|b| b.join(a.value().attr("href").unwrap_or("")).ok())
        {
            let s = h.to_string();
            let s = s.split('#').next().unwrap_or("").to_string();
            if !links.contains(&s) {
                links.push(s);
            }
        }
    }
    const STRIP: &[&str] = &["script", "style", "nav", "footer", "header", "noscript"];
    fn text_of(el: scraper::ElementRef<'_>, out: &mut String) {
        for c in el.children() {
            match c.value() {
                scraper::Node::Text(t) => out.push_str(t),
                scraper::Node::Element(e) if !STRIP.contains(&e.name()) => {
                    if let Some(r) = scraper::ElementRef::wrap(c) {
                        text_of(r, out);
                    }
                }
                _ => {}
            }
        }
    }
    let mut main = String::new();
    for m in doc.select(&sel("main, article")) {
        if !m.ancestors().any(|a| {
            a.value()
                .as_element()
                .is_some_and(|e| STRIP.contains(&e.name()))
        }) {
            text_of(m, &mut main);
        }
    }
    if main.is_empty()
        && let Some(b) = doc.select(&sel("body")).next()
    {
        text_of(b, &mut main);
    }
    let text = crate::scrape::squash(&main);
    let mut sentences = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() && cur.ends_with(['.', '!', '?']) {
            while chars.peek().is_some_and(|n| n.is_whitespace()) {
                chars.next();
            }
            sentences.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
    }
    sentences.push(cur);
    let sentences = sentences
        .into_iter()
        .filter(|s| {
            let n = s.encode_utf16().count();
            n > 40 && n < 400
        })
        .collect();
    (links, sentences)
}

/* ---------------- GA4 ---------------- */

pub async fn ga4_sync(id: i64, full: bool) -> Result<Value> {
    let p = db::get("SELECT * FROM ga4_properties WHERE id=?", params![id])?
        .ok_or_else(|| anyhow!("GA4 property not found"))?;
    let last = db::text(
        "SELECT MAX(date) d FROM ga4_rows WHERE property_id=?",
        params![id],
    )?;
    let start = if full || last.is_none() {
        days_ago_iso(480)
    } else {
        last.unwrap_or_default()
    };
    let prop = str_or(&p["property_id"], "");
    let prop = prop.strip_prefix("properties/").unwrap_or(&prop);
    let body = json!({
        "dateRanges": [{ "startDate": start, "endDate": days_ago_iso(1) }],
        "dimensions": [{ "name": "date" }, { "name": "landingPagePlusQueryString" }, { "name": "sessionDefaultChannelGroup" }],
        "metrics": [{ "name": "sessions" }, { "name": "totalUsers" }, { "name": "keyEvents" }, { "name": "totalRevenue" }], "limit": 250000,
    });
    let r = gapi(
        p["service_account_id"].as_i64().unwrap_or(0),
        SCOPE_GA4,
        &format!("https://analyticsdata.googleapis.com/v1beta/properties/{prop}:runReport"),
        None,
        Some(&body),
    )
    .await?;
    let rows = arr(&r["rows"]).to_vec();
    db::tx(|t| {
        let mut st = t.prepare_cached("INSERT OR REPLACE INTO ga4_rows (property_id, date, landing_page, channel, sessions, users, key_events, revenue) VALUES (?,?,?,?,?,?,?,?)")?;
        for row in &rows {
            let dv = |i: usize| str_or(&row["dimensionValues"][i]["value"], "");
            let mv = |i: usize| {
                db::sql(&db::num(crate::js::number(
                    &row["metricValues"][i]["value"],
                )))
            };
            let d = dv(0);
            let date = format!(
                "{}-{}-{}",
                d.get(0..4).unwrap_or(""),
                d.get(4..6).unwrap_or(""),
                d.get(6..8).unwrap_or("")
            );
            st.execute(params![
                id,
                date,
                dv(1).split('?').next().unwrap_or(""),
                dv(2),
                mv(0),
                mv(1),
                mv(2),
                mv(3)
            ])?;
        }
        Ok(())
    })?;
    db::run(
        "UPDATE ga4_properties SET last_sync=? WHERE id=?",
        params![db::now_iso(), id],
    )?;
    Ok(json!({ "rows": rows.len() }))
}

pub fn ga4_summary(id: f64, from: &str, to: &str) -> Result<Value> {
    Ok(json!({
        "daily": db::all("SELECT date, SUM(CASE WHEN channel='Organic Search' THEN sessions ELSE 0 END) organic, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY date ORDER BY date", params![id, from, to])?,
        "channels": db::all("SELECT channel, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY channel ORDER BY sessions DESC", params![id, from, to])?,
        "pages": db::all("SELECT landing_page, SUM(CASE WHEN channel='Organic Search' THEN sessions ELSE 0 END) organic, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY landing_page ORDER BY organic DESC LIMIT 1000", params![id, from, to])?,
    }))
}

/* ---------------- routes ---------------- */

async fn props_get(r: Req) -> ApiResult {
    if let Some(sa) = r.q("sites_for").filter(|s| !s.is_empty()) {
        let res = gapi(
            crate::js::number(&json!(sa)) as i64,
            SCOPE_GSC,
            "https://www.googleapis.com/webmasters/v3/sites",
            None,
            None,
        )
        .await?;
        return ok(or(&res["siteEntry"], &json!([])).clone());
    }
    ok(json!(db::all(
        "SELECT p.*, (SELECT COUNT(*) FROM gsc_rows r WHERE r.property_id=p.id) rows, (SELECT MIN(date) FROM gsc_rows r WHERE r.property_id=p.id) first_date, (SELECT MAX(date) FROM gsc_rows r WHERE r.property_id=p.id) last_date FROM gsc_properties p WHERE workspace_id=? ORDER BY site_url",
        params![r.ws]
    )?))
}

async fn props_post(r: Req) -> ApiResult {
    let (_, id) = db::run(
        "INSERT INTO gsc_properties (workspace_id, site_url, service_account_id) VALUES (?,?,?)",
        params![
            r.ws,
            db::sql(r.b("site_url")),
            db::sql(r.b("service_account_id"))
        ],
    )?;
    if r.b("sync") != &json!(false) {
        tokio::spawn(async move {
            if let Err(e) = sync_property(id, None, None, true).await {
                tracing::error!("{e}");
            }
        });
    }
    ok(json!({ "id": id }))
}

async fn props_delete(r: Req) -> ApiResult {
    let id = r.q_num("id", f64::NAN);
    db::run("DELETE FROM gsc_rows WHERE property_id=?", params![id])?;
    db::run(
        "DELETE FROM gsc_inspections WHERE property_id=?",
        params![id],
    )?;
    db::run("DELETE FROM gsc_properties WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

async fn gsc_get(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    let from = r
        .q("from")
        .map(str::to_string)
        .unwrap_or_else(|| days_ago_iso(90));
    let to = r
        .q("to")
        .map(str::to_string)
        .unwrap_or_else(|| days_ago_iso(2));
    match r.q("view") {
        Some("cannibalization") => ok(cannibalization(id, &from, &to, r.q_num("min", 50.0))?),
        Some("inspections") => ok(json!(db::all(
            "SELECT property_id, url, verdict, coverage_state, indexing_state, last_crawl, robots, canonical_google, canonical_user, checked_at FROM gsc_inspections WHERE property_id=? ORDER BY checked_at DESC",
            params![id]
        )?)),
        Some("sitemaps") => {
            let p = property_or_fail(id)?;
            let res = gapi(
                p["service_account_id"].as_i64().unwrap_or(0),
                SCOPE_GSC,
                &format!(
                    "https://www.googleapis.com/webmasters/v3/sites/{}/sitemaps",
                    encode_uri_component(&str_or(&p["site_url"], ""))
                ),
                None,
                None,
            )
            .await?;
            ok(or(&res["sitemap"], &json!([])).clone())
        }
        Some("topics") => ok(topic_clusters(
            id,
            r.ws,
            &from,
            &to,
            r.q("threshold")
                .map(|t| crate::js::number(&json!(t)))
                .unwrap_or(0.8),
        )
        .await?),
        Some("logs") => ok(json!(db::all(
            "SELECT * FROM run_logs WHERE owner_type='gsc' AND owner_id=? ORDER BY id DESC LIMIT 50",
            params![id]
        )?)),
        _ => {
            let f = Filters {
                from,
                to,
                query: r.q("query").map(str::to_string),
                query_mode: r.q("queryMode").map(str::to_string),
                page: r.q("page").map(str::to_string),
                page_mode: r.q("pageMode").map(str::to_string),
                min_impressions: r.q_num("minImpressions", 0.0),
                pos_min: r.q_num("posMin", 0.0),
                pos_max: r.q_num("posMax", 0.0),
            };
            ok(performance(id, &f)?)
        }
    }
}

async fn gsc_post(Path(id): Path<String>, r: Req) -> ApiResult {
    let id = id_of(&id);
    match r.b_str("action") {
        Some("sync") => ok(sync_property(id, None, None, util::truthy(r.b("full"))).await?),
        Some("inspect") => ok(inspect(id, arr(r.b("urls"))).await?),
        Some("submit_sitemap") => {
            let p = property_or_fail(id)?;
            let url = format!(
                "https://www.googleapis.com/webmasters/v3/sites/{}/sitemaps/{}",
                encode_uri_component(&str_or(&p["site_url"], "")),
                encode_uri_component(&str_or(r.b("feed"), "undefined"))
            );
            gapi(
                p["service_account_id"].as_i64().unwrap_or(0),
                SCOPE_GSC_FULL,
                &url,
                Some("PUT"),
                None,
            )
            .await?;
            ok(json!({ "ok": true }))
        }
        Some("internal_links") => {
            let urls: Vec<String> = arr(r.b("sitemapUrls"))
                .iter()
                .map(crate::js::string)
                .collect();
            let from = r
                .b_str("from")
                .map(str::to_string)
                .unwrap_or_else(|| days_ago_iso(90));
            let to = r
                .b_str("to")
                .map(str::to_string)
                .unwrap_or_else(|| days_ago_iso(2));
            ok(internal_link_suggestions(id, &from, &to, &urls).await?)
        }
        Some("index") => {
            let p = property_or_fail(id)?;
            ok(submit_indexing(
                p["service_account_id"].as_i64().unwrap_or(0),
                arr(r.b("urls")),
                &r.b_nn("type", "URL_UPDATED"),
                r.ws,
            )
            .await?)
        }
        _ => Err(anyhow!("Unknown action").into()),
    }
}

async fn tests_get(r: Req) -> ApiResult {
    if let Some(id) = r.q("id").filter(|s| !s.is_empty()) {
        let t = db::get(
            "SELECT * FROM seo_tests WHERE id=?",
            params![crate::js::number(&json!(id))],
        )?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
        let mut test = t.clone();
        test["config"] = db::j(&t["config"], json!({}));
        return ok(json!({ "test": test, "result": test_result(&t)? }));
    }
    let rows: Vec<Value> = db::all("SELECT t.*, p.site_url FROM seo_tests t JOIN gsc_properties p ON p.id=t.property_id WHERE t.workspace_id=? ORDER BY t.created_at DESC", params![r.ws])?
        .into_iter()
        .map(|mut t| {
            t["config"] = db::j(&t["config"], json!({}));
            t
        })
        .collect();
    ok(json!(rows))
}

async fn tests_post(r: Req) -> ApiResult {
    let (_, id) = db::run(
        "INSERT INTO seo_tests (workspace_id, property_id, name, type, config, start_date, end_date) VALUES (?,?,?,?,?,?,?)",
        params![
            r.ws,
            db::sql(r.b("property_id")),
            db::sql(r.b("name")),
            db::sql(r.b("type")),
            r.body.get("config").map(|v| v.to_string()),
            db::sql(r.b("start_date")),
            db::sql(r.b("end_date"))
        ],
    )?;
    ok(json!({ "id": id }))
}

async fn tests_patch(r: Req) -> ApiResult {
    db::run(
        "UPDATE seo_tests SET end_date=COALESCE(?,end_date), status=COALESCE(?,status) WHERE id=?",
        params![
            db::sql(r.b("end_date")),
            db::sql(r.b("status")),
            db::sql(r.b("id"))
        ],
    )?;
    ok(json!({ "ok": true }))
}

async fn tests_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM seo_tests WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}

async fn trackers_get(r: Req) -> ApiResult {
    if let Some(id) = r.q("id").filter(|s| !s.is_empty()) {
        let from = r
            .q("from")
            .map(str::to_string)
            .unwrap_or_else(|| days_ago_iso(90));
        let to = r
            .q("to")
            .map(str::to_string)
            .unwrap_or_else(|| days_ago_iso(2));
        return ok(gsc_tracker_data(
            crate::js::number(&json!(id)) as i64,
            &from,
            &to,
        )?);
    }
    let rows: Vec<Value> = db::all("SELECT t.*, p.site_url FROM gsc_trackers t JOIN gsc_properties p ON p.id=t.property_id WHERE t.workspace_id=? ORDER BY t.created_at DESC", params![r.ws])?
        .into_iter()
        .map(|mut t| {
            t["keywords"] = db::j(&t["keywords"], json!([]));
            t["tags"] = db::j(&t["tags"], json!([]));
            t
        })
        .collect();
    ok(json!(rows))
}

async fn trackers_post(r: Req) -> ApiResult {
    let mut kws = r.b("keywords").clone();
    if util::truthy(r.b("auto")) {
        let rows = db::all(
            "SELECT query FROM gsc_rows WHERE property_id=? AND date>=? GROUP BY query ORDER BY SUM(clicks) DESC LIMIT ?",
            params![
                db::sql(r.b("property_id")),
                days_ago_iso(90),
                db::sql(r.b("auto"))
            ],
        )?;
        kws = json!(rows.iter().map(|x| x["query"].clone()).collect::<Vec<_>>());
    }
    let (_, id) = db::run(
        "INSERT INTO gsc_trackers (workspace_id, property_id, name, keywords, tags) VALUES (?,?,?,?,?)",
        params![
            r.ws,
            db::sql(r.b("property_id")),
            db::sql(r.b("name")),
            (!kws.is_null()).then(|| kws.to_string()),
            or(r.b("tags"), &json!([])).to_string()
        ],
    )?;
    ok(json!({ "id": id }))
}

async fn trackers_patch(r: Req) -> ApiResult {
    if util::truthy(r.b("clone")) {
        let t = db::get(
            "SELECT * FROM gsc_trackers WHERE id=?",
            params![db::sql(r.b("id"))],
        )?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'workspace_id')"))?;
        let (_, id) = db::run(
            "INSERT INTO gsc_trackers (workspace_id, property_id, name, keywords, tags) VALUES (?,?,?,?,?)",
            params![
                db::sql(&t["workspace_id"]),
                db::sql(&t["property_id"]),
                format!("{} (copy)", str_or(&t["name"], "null")),
                db::sql(&t["keywords"]),
                db::sql(&t["tags"])
            ],
        )?;
        return ok(json!({ "id": id }));
    }
    let kws = if util::truthy(r.b("keywords")) {
        Some(r.b("keywords").to_string())
    } else {
        None
    };
    db::run(
        "UPDATE gsc_trackers SET keywords=COALESCE(?,keywords), name=COALESCE(?,name) WHERE id=?",
        params![kws, db::sql(r.b("name")), db::sql(r.b("id"))],
    )?;
    ok(json!({ "ok": true }))
}

async fn trackers_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM gsc_trackers WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}

async fn ga4_get(r: Req) -> ApiResult {
    if let Some(id) = r.q("id").filter(|s| !s.is_empty()) {
        let from = r
            .q("from")
            .map(str::to_string)
            .unwrap_or_else(|| days_ago_iso(90));
        let to = r
            .q("to")
            .map(str::to_string)
            .unwrap_or_else(|| days_ago_iso(1));
        return ok(ga4_summary(crate::js::number(&json!(id)), &from, &to)?);
    }
    ok(json!(db::all(
        "SELECT p.*, (SELECT COUNT(*) FROM ga4_rows r WHERE r.property_id=p.id) rows FROM ga4_properties p WHERE workspace_id=? ORDER BY name",
        params![r.ws]
    )?))
}

async fn ga4_post(r: Req) -> ApiResult {
    if r.b_str("action") == Some("sync") {
        return ok(ga4_sync(crate::js::number(r.b("id")) as i64, true).await?);
    }
    let name = or(r.b("name"), r.b("property_id")).clone();
    let (_, id) = db::run(
        "INSERT INTO ga4_properties (workspace_id, property_id, name, service_account_id) VALUES (?,?,?,?)",
        params![
            r.ws,
            db::sql(r.b("property_id")),
            db::sql(&name),
            db::sql(r.b("service_account_id"))
        ],
    )?;
    tokio::spawn(async move {
        if let Err(e) = ga4_sync(id, true).await {
            tracing::error!("{e}");
        }
    });
    ok(json!({ "id": id }))
}

async fn ga4_delete(r: Req) -> ApiResult {
    let id = r.q_num("id", f64::NAN);
    db::run("DELETE FROM ga4_rows WHERE property_id=?", params![id])?;
    db::run("DELETE FROM ga4_properties WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

async fn sa_get(_r: Req) -> ApiResult {
    ok(json!(db::all(
        "SELECT id, name, client_email, created_at FROM service_accounts ORDER BY id",
        []
    )?))
}

async fn sa_post(r: Req) -> ApiResult {
    let raw = str_or(r.b("json"), "undefined");
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| anyhow!("Invalid JSON key file"))?;
    if !util::truthy(&parsed["client_email"]) || !util::truthy(&parsed["private_key"]) {
        return Err(anyhow!("JSON must contain client_email and private_key").into());
    }
    let name = if util::truthy(r.b("name")) {
        r.b("name").clone()
    } else {
        parsed["client_email"].clone()
    };
    let (_, id) = db::run(
        "INSERT INTO service_accounts (name, client_email, json) VALUES (?,?,?)",
        params![db::sql(&name), db::sql(&parsed["client_email"]), raw],
    )?;
    ok(json!({ "id": id, "client_email": parsed["client_email"] }))
}

async fn sa_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM service_accounts WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}
