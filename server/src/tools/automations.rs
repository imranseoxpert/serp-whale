//! Port of src/lib/tools/automations.ts and the automations route: webhooks, email and HTML exports
//! fired when trackers or reports finish.

use crate::api::{ApiResult, Req, ok};
use crate::js::{arr, or, str_or};
use crate::{db, dfs, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::Router;
use axum::routing::get;
use regex::Regex;
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;
use std::time::Duration;

pub fn router() -> Router {
    Router::new().route(
        "/api/automations",
        get(list_route).post(save_route).delete(delete_route),
    )
}

pub fn init() {
    crate::reports::set_on_done(|id| {
        tokio::spawn(fire_trigger("report_done", id, json!({})));
    });
}

pub fn triggers() -> Value {
    json!([
        { "id": "rank_tracker_done", "name": "Organic Rank Tracker run finished" }, { "id": "gmb_tracker_done", "name": "GMB Rank Tracker run finished" },
        { "id": "llm_tracker_done", "name": "LLM Rank Tracker run finished" }, { "id": "reviews_done", "name": "Google Business Reviews snapshot finished" },
        { "id": "report_done", "name": "Any report/job finished" },
    ])
}

/// `{{ key }}` → `String(vars[key] ?? "")`
fn render(tpl: &str, vars: &Value) -> String {
    static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{\s*(\w+)\s*\}\}").unwrap());
    RE.replace_all(tpl, |c: &regex::Captures<'_>| str_or(&vars[&c[1]], ""))
        .into_owned()
}

fn now_iso_ms() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

/// Copy `src`'s keys into `dst` (Object.assign), skipping JS-undefined (absent) values.
fn assign(dst: &mut Map<String, Value>, src: Value) {
    if let Value::Object(m) = src {
        dst.extend(m);
    }
}

fn last_of(v: &Value) -> Value {
    arr(v).last().cloned().unwrap_or(Value::Null)
}

pub async fn build_payload(trigger: &str, target_id: i64, extra: Value) -> Result<Value> {
    let mut base = Map::new();
    base.insert("trigger".into(), json!(trigger));
    base.insert("targetId".into(), json!(target_id));
    assign(&mut base, extra);
    base.insert("at".into(), json!(now_iso_ms()));
    let app = settings::get("report_domain", "http://localhost:3000");
    base.insert("appUrl".into(), json!(app));
    let mut put = |k: &str, v: &Value| {
        base.insert(k.to_string(), v.clone());
    };
    match trigger {
        "rank_tracker_done" => {
            let o = crate::tools::rank_tracker::overview(target_id, None, None)?;
            let last = last_of(&o["series"]);
            let d = &o["distribution"];
            put("name", &o["tracker"]["name"]);
            put("domain", &o["tracker"]["domain"]);
            for (k, src) in [
                ("avgPosition", &last["avg_position"]),
                ("visibility", &last["visibility"]),
                ("top3", &last["top3"]),
                ("top10", &last["top10"]),
            ] {
                if !last.is_null() {
                    put(k, src);
                }
            }
            for k in ["improved", "declined", "new", "lost"] {
                put(k, &d[k]);
            }
            put("link", &json!(format!("{app}/rank-tracker/{target_id}")));
            put(
                "reportLink",
                &json!(format!("{app}/rank-tracker/{target_id}/report")),
            );
            let kws: Vec<Value> = arr(&o["rows"]).iter().map(|r| json!({ "keyword": r["keyword"], "position": r["position"], "diff": r["diff"], "url": r["url"] })).collect();
            put("keywords", &json!(kws));
        }
        "gmb_tracker_done" => {
            let o = crate::tools::gmb_tracker::gmb_overview(target_id)?;
            put("name", &o["tracker"]["name"]);
            put("business", &o["tracker"]["business_name"]);
            if !o["last"].is_null() {
                for (k, f) in [
                    ("arp", "arp"),
                    ("atrp", "atrp"),
                    ("solv", "solv"),
                    ("top3", "top3"),
                ] {
                    put(k, &o["last"][f]);
                }
            }
            put("link", &json!(format!("{app}/gmb-tracker/{target_id}")));
        }
        "llm_tracker_done" => {
            let o = crate::tools::llm_tracker::llm_overview(target_id)?;
            put("name", &o["tracker"]["name"]);
            if !o["me"].is_null() {
                put("visibility", &o["me"]["visibility"]);
                put("avgPosition", &o["me"]["avg_position"]);
                put("citations", &o["me"]["citations"]);
            }
            put(
                "link",
                &json!(format!("{app}/llm-rank-tracker/{target_id}")),
            );
        }
        "reviews_done" => {
            let d = crate::tools::reviews::fetcher_detail(target_id)?;
            let snap = arr(&d["snapshots"]).first().cloned().unwrap_or(Value::Null);
            let sid = snap["id"].clone();
            let new_reviews: Vec<Value> = arr(&d["reviews"])
                .iter()
                .filter(|r| r["last_snapshot_id"] == sid && r["first_snapshot_id"] == sid)
                .cloned()
                .collect();
            put("businessName", &d["fetcher"]["name"]);
            put("address", &d["fetcher"]["address"]);
            put("placeID", &d["fetcher"]["place_id"]);
            put("newReviewsCount", &json!(new_reviews.len()));
            if !snap.is_null() {
                put("averageRating", &snap["rating"]);
                put("totalReviews", &snap["total_reviews"]);
            }
            let list: Vec<String> = new_reviews
                .iter()
                .map(|r| {
                    let n = crate::js::number(or(&r["rating"], &json!(0)));
                    let stars = "★".repeat(if n.is_finite() && n > 0.0 {
                        n as usize
                    } else {
                        0
                    });
                    format!(
                        "{stars} {}: {}",
                        str_or(&r["reviewer"], "null"),
                        crate::tools::keywords::slice16(&str_or(&r["text"], ""), 200)
                    )
                })
                .collect();
            put("reviewsList", &json!(list.join("\n")));
            put("newReviews", &json!(new_reviews));
            put("link", &json!(format!("{app}/reviews/{target_id}")));
        }
        "report_done" => {
            let r = db::get(
                "SELECT id, tool, name, status, cost FROM reports WHERE id=?",
                params![target_id],
            )?;
            let tool = r
                .as_ref()
                .map(|r| str_or(&r["tool"], "undefined"))
                .unwrap_or_else(|| "undefined".into());
            if let Some(r) = r {
                assign(&mut base, r);
            }
            base.insert("link".into(), json!(format!("{app}/{tool}/{target_id}")));
        }
        _ => {}
    }
    Ok(Value::Object(base))
}

pub async fn send_email(to: &str, subject: &str, text: &str) -> Result<()> {
    use lettre::message::Mailbox;
    use lettre::transport::smtp::authentication::Credentials;
    use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
    let host = settings::get_or_empty("smtp_host");
    if host.is_empty() {
        bail!("SMTP not configured (Settings → Email)");
    }
    let port_s = settings::get("smtp_port", "587");
    let port: u16 = port_s.trim().parse().unwrap_or(587);
    let user = settings::get_or_empty("smtp_user");
    let from = settings::get("smtp_from", &user);
    let mut b = if settings::get_or_empty("smtp_port") == "465" {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&host)?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&host)?
    }
    .port(port);
    if !user.is_empty() {
        b = b.credentials(Credentials::new(user, settings::get_or_empty("smtp_pass")));
    }
    let msg = Message::builder()
        .from(
            from.parse::<Mailbox>()
                .map_err(|e| anyhow!("Invalid from address: {e}"))?,
        )
        .to(to
            .parse::<Mailbox>()
            .map_err(|e| anyhow!("Invalid recipient: {e}"))?)
        .subject(subject)
        .body(text.to_string())?;
    b.build().send(msg).await?;
    Ok(())
}

async fn run_action(a: &Value, mut payload: Value, cfg: &Value) -> Result<String> {
    match a["type"].as_str() {
        Some("webhook") => {
            let url = str_or(&a["url"], "undefined");
            let mut rq = dfs::http()
                .post(&url)
                .header("content-type", "application/json")
                .timeout(Duration::from_secs(20))
                .body(payload.to_string());
            if util::truthy(&a["secret"]) {
                rq = rq.header("x-seo-forge-secret", crate::js::string(&a["secret"]));
            }
            let r = rq.send().await?;
            Ok(format!("webhook {url} → {}", r.status().as_u16()))
        }
        Some("email") => {
            let threshold = crate::js::number(or(&cfg["ratingThreshold"], &json!(0)));
            let include_all = cfg["includeAllReviews"] != json!(false);
            if payload["trigger"] == "reviews_done" {
                let list = arr(&payload["newReviews"]).to_vec();
                let matching: Vec<Value> = if include_all {
                    list
                } else {
                    list.into_iter()
                        .filter(|r| crate::js::number(&r["rating"]) <= threshold)
                        .collect()
                };
                payload["newReviewsMatchingCount"] = json!(matching.len());
                payload["ratingThreshold"] = db::num(threshold);
                if matching.is_empty() {
                    return Ok("email skipped: no matching new reviews".into());
                }
            }
            let subject = render(
                a["subject"]
                    .as_str()
                    .unwrap_or("[SERP Whale] {{name}}{{businessName}} finished"),
                &payload,
            );
            let text = render(
                a["template"].as_str().unwrap_or("{{name}}{{businessName}}\nAverage position: {{avgPosition}}\nVisibility: {{visibility}}\nImproved: {{improved}} · Declined: {{declined}}\nNew reviews: {{newReviewsCount}}\n{{reviewsList}}\n\n{{link}}"),
                &payload,
            );
            let to = str_or(&a["to"], "undefined");
            send_email(&to, &subject, &text).await?;
            Ok(format!("email → {to}"))
        }
        Some("pdf") => {
            let dir = if util::truthy(&a["folder"]) {
                std::path::PathBuf::from(crate::js::string(&a["folder"]))
            } else {
                db::data_dir().join("exports")
            };
            std::fs::create_dir_all(&dir)?;
            let stamp = chrono::Utc::now()
                .format("%Y-%m-%dT%H:%M:%S")
                .to_string()
                .replace([':', 'T'], "-");
            let file = dir.join(format!(
                "{}-{}-{stamp}.html",
                str_or(&payload["trigger"], "undefined"),
                str_or(&payload["targetId"], "undefined")
            ));
            let rows: String = arr(&payload["keywords"])
                .iter()
                .map(|k| {
                    format!(
                        "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                        str_or(&k["keyword"], "undefined"),
                        str_or(&k["position"], "100+"),
                        str_or(&k["diff"], ""),
                        str_or(&k["url"], "")
                    )
                })
                .collect();
            let title = str_or(or(&payload["name"], &payload["businessName"]), "Report");
            let heading = str_or(or(&payload["name"], &payload["businessName"]), "");
            let table = if rows.is_empty() {
                String::new()
            } else {
                format!(
                    "<table><tr><th>Keyword</th><th>Position</th><th>Change</th><th>URL</th></tr>{rows}</table>"
                )
            };
            let html = format!(
                "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title><style>body{{font-family:system-ui;padding:32px}}table{{border-collapse:collapse;width:100%;font-size:13px}}td,th{{border-bottom:1px solid #ddd;padding:4px;text-align:left}}</style></head><body><h1>{} · {heading}</h1><p>{}</p><p>Average position {} · Visibility {}</p>{table}</body></html>",
                settings::get("brand_name", "SERP Whale"),
                str_or(&payload["at"], "undefined"),
                str_or(or(&payload["avgPosition"], &payload["arp"]), ""),
                str_or(or(&payload["visibility"], &payload["solv"]), ""),
            );
            std::fs::write(&file, html)?;
            Ok(format!(
                "exported {} (open in a browser → Print → Save as PDF)",
                file.display()
            ))
        }
        _ => Ok("unknown action".into()),
    }
}

/// Fire all enabled automations matching a trigger; each action gets up to 3 attempts. Never fails.
pub async fn fire_trigger(trigger: &'static str, target_id: i64, extra: Value) {
    let autos = db::all("SELECT * FROM automations WHERE enabled=1 AND trigger=? AND (target_id IS NULL OR target_id=?)", params![trigger, target_id]).unwrap_or_default();
    if autos.is_empty() {
        return;
    }
    let Ok(payload) = build_payload(trigger, target_id, extra).await else {
        return;
    };
    for a in autos {
        let mut lines = Vec::new();
        let mut status = "ok";
        for act in arr(&db::j(&a["actions"], json!([]))) {
            let cfg = or(&act["config"], &json!({})).clone();
            let mut last_err = String::new();
            for attempt in 1..=3u64 {
                match run_action(act, payload.clone(), &cfg).await {
                    Ok(l) => {
                        lines.push(l);
                        last_err.clear();
                        break;
                    }
                    Err(e) => {
                        last_err = e.to_string();
                        tokio::time::sleep(Duration::from_millis(attempt * 2000)).await;
                    }
                }
            }
            if !last_err.is_empty() {
                lines.push(format!(
                    "{} failed: {last_err}",
                    str_or(&act["type"], "undefined")
                ));
                status = "error";
            }
        }
        let _ = db::run(
            "INSERT INTO automation_runs (automation_id, status, log) VALUES (?,?,?)",
            params![a["id"].as_i64(), status, lines.join("\n")],
        );
    }
}

pub async fn test_automation(id: i64) -> Result<Vec<String>> {
    let a = db::get("SELECT * FROM automations WHERE id=?", params![id])?
        .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'trigger')"))?;
    let trigger = str_or(&a["trigger"], "");
    let table = match trigger.as_str() {
        "gmb_tracker_done" => "gmb_trackers",
        "llm_tracker_done" => "llm_trackers",
        "reviews_done" => "review_fetchers",
        "report_done" => "reports",
        _ => "rank_trackers",
    };
    let target = match a["target_id"].as_i64() {
        Some(t) => Some(t),
        None => db::get(
            &format!("SELECT id FROM {table} WHERE workspace_id=? ORDER BY id DESC LIMIT 1"),
            params![a["workspace_id"].as_i64()],
        )?
        .and_then(|r| r["id"].as_i64()),
    };
    let Some(target) = target else {
        bail!("No target available to build a sample payload")
    };
    let payload = build_payload(&trigger, target, json!({ "test": true })).await?;
    let mut lines = Vec::new();
    for act in arr(&db::j(&a["actions"], json!([]))) {
        let cfg = or(&act["config"], &json!({})).clone();
        match run_action(act, payload.clone(), &cfg).await {
            Ok(l) => lines.push(l),
            Err(e) => lines.push(format!("{} failed: {e}", str_or(&act["type"], "undefined"))),
        }
    }
    db::run(
        "INSERT INTO automation_runs (automation_id, status, log) VALUES (?,?,?)",
        params![id, "test", lines.join("\n")],
    )?;
    Ok(lines)
}

async fn list_route(r: Req) -> ApiResult {
    if let Some(id) = r.q("runs").filter(|s| !s.is_empty()) {
        return ok(json!(db::all(
            "SELECT * FROM automation_runs WHERE automation_id=? ORDER BY id DESC LIMIT 50",
            params![crate::js::number(&json!(id))]
        )?));
    }
    let autos: Vec<Value> = db::all(
        "SELECT a.*, (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id=a.id) runs, (SELECT status FROM automation_runs r WHERE r.automation_id=a.id ORDER BY id DESC LIMIT 1) last_status FROM automations a WHERE workspace_id=? ORDER BY id DESC",
        params![r.ws],
    )?
    .into_iter()
    .map(|mut a| {
        a["actions"] = db::j(&a["actions"], json!([]));
        a
    })
    .collect();
    let t = |table: &str| {
        db::all(
            &format!("SELECT id, name FROM {table} WHERE workspace_id=?"),
            params![r.ws],
        )
    };
    ok(json!({
        "triggers": triggers(), "automations": autos,
        "targets": { "rank_tracker_done": t("rank_trackers")?, "gmb_tracker_done": t("gmb_trackers")?, "llm_tracker_done": t("llm_trackers")?, "reviews_done": t("review_fetchers")? },
    }))
}

async fn save_route(r: Req) -> ApiResult {
    let id = r.b("id");
    if util::truthy(r.b("test")) && util::truthy(id) {
        return ok(json!({ "lines": test_automation(crate::js::number(id) as i64).await? }));
    }
    let actions = r.body.get("actions").map(|v| v.to_string());
    let enabled = (r.b("enabled") != &json!(false)) as i64;
    if util::truthy(id) {
        db::run(
            "UPDATE automations SET name=?, trigger=?, target_id=?, actions=?, enabled=? WHERE id=?",
            params![
                db::sql(r.b("name")),
                db::sql(r.b("trigger")),
                db::sql(r.b("target_id")),
                actions,
                enabled,
                db::sql(id)
            ],
        )?;
        return ok(json!({ "id": id }));
    }
    let (_, nid) = db::run(
        "INSERT INTO automations (workspace_id, name, trigger, target_id, actions, enabled) VALUES (?,?,?,?,?,?)",
        params![
            r.ws,
            db::sql(r.b("name")),
            db::sql(r.b("trigger")),
            db::sql(r.b("target_id")),
            actions,
            enabled
        ],
    )?;
    ok(json!({ "id": nid }))
}

async fn delete_route(r: Req) -> ApiResult {
    let id = r.q_num("id", f64::NAN);
    db::run(
        "DELETE FROM automation_runs WHERE automation_id=?",
        params![id],
    )?;
    db::run("DELETE FROM automations WHERE id=?", params![id])?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn templates() {
        assert_eq!(
            render(
                "Hi {{ name }} {{missing}}!",
                &json!({"name": "Ann", "n": 2})
            ),
            "Hi Ann !"
        );
        assert_eq!(render("{{n}}", &json!({"n": 2.5})), "2.5");
    }
}
