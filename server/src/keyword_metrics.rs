//! Port of src/lib/keyword-metrics.ts (+ src/lib/shared/metrics.ts): six volume sources,
//! keyword difficulty and search intent. Maps keep insertion order like JS `Map`.

use crate::dfs::{self, Opts};
use crate::js::{arr, pick, str_or};
use anyhow::Result;
use serde_json::{Map, Value, json};

pub const SOURCES: &[&str] = &[
    "labs",
    "google_ads",
    "clickstream",
    "dfs_search_volume",
    "clickstream_bulk",
    "bing",
];

pub fn metric_sources() -> Value {
    json!([
        { "id": "labs", "name": "DataForSEO Labs (volume, CPC, KD, intent)", "note": "Keyword overview from DataForSEO Labs: volume, CPC, difficulty, intent and 12-month trend in one call.", "pricePer1k": "~$0.60 + $0.01/kw" },
        { "id": "google_ads", "name": "Google Ads (live)", "note": "Search volume, CPC and competition straight from Google Ads. Difficulty is added from Labs.", "pricePer1k": "~$0.05 + KD" },
        { "id": "clickstream", "name": "Clickstream-normalized", "note": "DataForSEO search volume blended with clickstream data.", "pricePer1k": "~$0.08" },
        { "id": "dfs_search_volume", "name": "DataForSEO Search Volume", "note": "DataForSEO's own search-volume model.", "pricePer1k": "~$0.05" },
        { "id": "clickstream_bulk", "name": "Clickstream bulk", "note": "Bulk clickstream volume with monthly breakdown.", "pricePer1k": "~$0.10" },
        { "id": "bing", "name": "Bing (normalized)", "note": "Bing Ads search volume.", "pricePer1k": "~$0.05" },
    ])
}

/// `serpCost(depth, mode)`: Google SERPs are billed per page of 10 results.
pub fn serp_cost(depth: f64, mode: &str) -> f64 {
    let per_page = match mode {
        "live" => 0.002,
        "high" => 0.0012,
        _ => 0.0006,
    };
    (depth / 10.0).ceil().max(1.0) * per_page
}

pub struct Loc<'a> {
    pub location_code: Value,
    pub language_code: Value,
    pub tool: Option<&'a str>,
    pub cache_sec: Option<i64>,
}

fn monthly(ms: &Value) -> Value {
    match ms.as_array() {
        Some(a) => Value::Array(
            a.iter()
                .map(|m| pick(m, &["year", "month", "search_volume"]))
                .collect(),
        ),
        None => Value::Null,
    }
}

#[allow(clippy::too_many_arguments)]
fn metrics(
    keyword: &str,
    volume: &Value,
    cpc: &Value,
    kd: &Value,
    intent: &Value,
    competition: &Value,
    trend: Value,
    source: &str,
) -> Value {
    json!({ "keyword": keyword, "volume": volume, "cpc": cpc, "kd": kd, "intent": intent, "competition": competition, "trend": trend, "source": source })
}

/// Unique, trimmed, lowercased keywords in first-seen order.
pub fn unique_lower(keywords: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for k in keywords {
        let k = k.trim().to_lowercase();
        if !k.is_empty() && !out.contains(&k) {
            out.push(k);
        }
    }
    out
}

/// Returns (keyword → metrics, cost).
pub async fn fetch(
    keywords: &[String],
    source: &str,
    loc: &Loc<'_>,
) -> Result<(Map<String, Value>, f64)> {
    let mut map = Map::new();
    let mut cost = 0.0;
    let kws = unique_lower(keywords);
    let opts =
        Opts::tool(loc.tool.unwrap_or("keyword-metrics")).cache(loc.cache_sec.unwrap_or(7 * 86400));
    let task = |batch: &[String]| json!({ "keywords": batch, "location_code": loc.location_code, "language_code": loc.language_code });
    match source {
        "labs" => {
            for batch in kws.chunks(700) {
                let t = json!({ "keywords": batch, "location_code": loc.location_code, "language_code": loc.language_code, "include_serp_info": false });
                let (results, c, _) =
                    dfs::results("/v3/dataforseo_labs/google/keyword_overview/live", t, &opts)
                        .await?;
                cost += c;
                for r in &results {
                    for it in arr(&r["items"]) {
                        let k = str_or(&it["keyword"], "undefined");
                        let ki = &it["keyword_info"];
                        let m = metrics(
                            &k,
                            &ki["search_volume"],
                            &ki["cpc"],
                            &it["keyword_properties"]["keyword_difficulty"],
                            &it["search_intent_info"]["main_intent"],
                            &ki["competition"],
                            monthly(&ki["monthly_searches"]),
                            source,
                        );
                        map.insert(k, m);
                    }
                }
            }
        }
        "google_ads" => {
            for batch in kws.chunks(1000) {
                let (results, c, _) = dfs::results(
                    "/v3/keywords_data/google_ads/search_volume/live",
                    task(batch),
                    &opts,
                )
                .await?;
                cost += c;
                for r in &results {
                    let k = str_or(&r["keyword"], "undefined");
                    let m = metrics(
                        &k,
                        &r["search_volume"],
                        &r["cpc"],
                        &Value::Null,
                        &Value::Null,
                        &r["competition_index"],
                        monthly(&r["monthly_searches"]),
                        source,
                    );
                    map.insert(k, m);
                }
            }
            let (kd, c) = fetch_keyword_difficulty(&kws, loc).await?;
            cost += c;
            for (k, v) in kd {
                if let Some(m) = map.get_mut(&k) {
                    m["kd"] = v;
                }
            }
        }
        "bing" => {
            for batch in kws.chunks(1000) {
                let (results, c, _) = dfs::results(
                    "/v3/keywords_data/bing/search_volume/live",
                    task(batch),
                    &opts,
                )
                .await?;
                cost += c;
                for r in &results {
                    let k = str_or(&r["keyword"], "undefined");
                    let m = metrics(
                        &k,
                        &r["search_volume"],
                        &r["cpc"],
                        &Value::Null,
                        &Value::Null,
                        &r["competition"],
                        monthly(&r["monthly_searches"]),
                        source,
                    );
                    map.insert(k, m);
                }
            }
        }
        _ => {
            let path = if source == "clickstream_bulk" {
                "/v3/keywords_data/clickstream_data/bulk_search_volume/live"
            } else {
                "/v3/keywords_data/clickstream_data/dataforseo_search_volume/live"
            };
            for batch in kws.chunks(1000) {
                let mut t = task(batch);
                if source == "clickstream" {
                    t["use_clickstream"] = json!(true);
                }
                let (results, c, _) = dfs::results(path, t, &opts).await?;
                cost += c;
                for r in &results {
                    for it in arr(&r["items"]) {
                        let k = str_or(&it["keyword"], "undefined");
                        let m = metrics(
                            &k,
                            &it["search_volume"],
                            &Value::Null,
                            &Value::Null,
                            &Value::Null,
                            &Value::Null,
                            monthly(&it["monthly_searches"]),
                            source,
                        );
                        map.insert(k, m);
                    }
                }
            }
        }
    }
    Ok((map, cost))
}

pub async fn fetch_keyword_difficulty(
    keywords: &[String],
    loc: &Loc<'_>,
) -> Result<(Map<String, Value>, f64)> {
    let mut map = Map::new();
    let mut cost = 0.0;
    let opts = Opts::tool(loc.tool.unwrap_or("keyword-metrics")).cache(7 * 86400);
    for batch in keywords.chunks(1000) {
        let t = json!({ "keywords": batch, "location_code": loc.location_code, "language_code": loc.language_code });
        let (results, c, _) = dfs::results(
            "/v3/dataforseo_labs/google/bulk_keyword_difficulty/live",
            t,
            &opts,
        )
        .await?;
        cost += c;
        for r in &results {
            for it in arr(&r["items"]) {
                if !it["keyword_difficulty"].is_null() {
                    map.insert(
                        str_or(&it["keyword"], "undefined"),
                        crate::db::num(crate::js::number(&it["keyword_difficulty"])),
                    );
                }
            }
        }
    }
    Ok((map, cost))
}

/// Returns (keyword → {intent, probability, secondary}, cost).
pub async fn fetch_search_intent(
    keywords: &[String],
    language_code: &Value,
    tool: Option<&str>,
) -> Result<(Map<String, Value>, f64)> {
    let mut map = Map::new();
    let mut cost = 0.0;
    let opts = Opts::tool(tool.unwrap_or("search-intent")).cache(30 * 86400);
    for batch in keywords.chunks(1000) {
        let (results, c, _) = dfs::results(
            "/v3/dataforseo_labs/google/search_intent/live",
            json!({ "keywords": batch, "language_code": language_code }),
            &opts,
        )
        .await?;
        cost += c;
        for r in &results {
            for it in arr(&r["items"]) {
                let ki = if it["keyword_intent"].is_null() {
                    json!({ "label": "", "probability": 0 })
                } else {
                    it["keyword_intent"].clone()
                };
                let sec: Vec<Value> = arr(&it["secondary_keyword_intents"])
                    .iter()
                    .map(|s| s["label"].clone())
                    .collect();
                let entry = crate::js::pick(
                    &json!({ "intent": ki["label"], "probability": ki["probability"], "secondary": sec }),
                    &["intent", "probability", "secondary"],
                );
                map.insert(str_or(&it["keyword"], "undefined"), entry);
            }
        }
    }
    Ok((map, cost))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn serp_cost_pages() {
        assert!((serp_cost(100.0, "live") - 0.02).abs() < 1e-12);
        assert!((serp_cost(5.0, "queue") - 0.0006).abs() < 1e-12);
        assert_eq!(
            unique_lower(&[" A".into(), "a".into(), "".into(), "b".into()]),
            vec!["a", "b"]
        );
    }
}
