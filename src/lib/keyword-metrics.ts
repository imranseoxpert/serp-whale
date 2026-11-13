import { dfsResults } from "./dataforseo";
import { chunk } from "./util";

import type { Metrics, MetricsSource } from "./shared/metrics";
import { METRIC_SOURCES } from "./shared/metrics";
export type { Metrics, MetricsSource };
export { METRIC_SOURCES };

type Loc = { location_code: number; language_code: string; tool?: string; cacheSec?: number };

function monthly(ms: unknown) {
  return Array.isArray(ms) ? (ms as { year: number; month: number; search_volume: number }[]).map((m) => ({ year: m.year, month: m.month, search_volume: m.search_volume })) : null;
}

export async function fetchKeywordMetrics(keywords: string[], source: MetricsSource, loc: Loc): Promise<{ map: Map<string, Metrics>; cost: number }> {
  const map = new Map<string, Metrics>();
  let cost = 0;
  const kws = Array.from(new Set(keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)));
  const opts = { tool: loc.tool ?? "keyword-metrics", cacheSec: loc.cacheSec ?? 7 * 86400 };
  if (source === "labs") {
    for (const batch of chunk(kws, 700)) {
      const { results, cost: c } = await dfsResults("/v3/dataforseo_labs/google/keyword_overview/live", { keywords: batch, location_code: loc.location_code, language_code: loc.language_code, include_serp_info: false }, opts);
      cost += c;
      for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) {
        const ki = (it.keyword_info as Record<string, unknown>) ?? {};
        const kp = (it.keyword_properties as Record<string, unknown>) ?? {};
        const si = (it.search_intent_info as Record<string, unknown>) ?? {};
        map.set(String(it.keyword), { keyword: String(it.keyword), volume: (ki.search_volume as number) ?? null, cpc: (ki.cpc as number) ?? null, kd: (kp.keyword_difficulty as number) ?? null, intent: (si.main_intent as string) ?? null, competition: (ki.competition as number) ?? null, trend: monthly(ki.monthly_searches), source });
      }
    }
    return { map, cost };
  }
  if (source === "google_ads") {
    for (const batch of chunk(kws, 1000)) {
      const { results, cost: c } = await dfsResults("/v3/keywords_data/google_ads/search_volume/live", { keywords: batch, location_code: loc.location_code, language_code: loc.language_code }, opts);
      cost += c;
      for (const r of results) map.set(String(r.keyword), { keyword: String(r.keyword), volume: (r.search_volume as number) ?? null, cpc: (r.cpc as number) ?? null, kd: null, intent: null, competition: (r.competition_index as number) ?? null, trend: monthly(r.monthly_searches), source });
    }
    const kd = await fetchKeywordDifficulty(kws, loc);
    cost += kd.cost;
    for (const [k, v] of kd.map) { const m = map.get(k); if (m) m.kd = v; }
    return { map, cost };
  }
  if (source === "bing") {
    for (const batch of chunk(kws, 1000)) {
      const { results, cost: c } = await dfsResults("/v3/keywords_data/bing/search_volume/live", { keywords: batch, location_code: loc.location_code, language_code: loc.language_code }, opts);
      cost += c;
      for (const r of results) map.set(String(r.keyword), { keyword: String(r.keyword), volume: (r.search_volume as number) ?? null, cpc: (r.cpc as number) ?? null, kd: null, intent: null, competition: (r.competition as number) ?? null, trend: monthly(r.monthly_searches), source });
    }
    return { map, cost };
  }
  const path = source === "clickstream_bulk" ? "/v3/keywords_data/clickstream_data/bulk_search_volume/live" : "/v3/keywords_data/clickstream_data/dataforseo_search_volume/live";
  for (const batch of chunk(kws, 1000)) {
    const task: Record<string, unknown> = { keywords: batch, location_code: loc.location_code, language_code: loc.language_code };
    if (source === "clickstream") task.use_clickstream = true;
    const { results, cost: c } = await dfsResults(path, task, opts);
    cost += c;
    for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) map.set(String(it.keyword), { keyword: String(it.keyword), volume: (it.search_volume as number) ?? null, cpc: null, kd: null, intent: null, competition: null, trend: monthly(it.monthly_searches), source });
  }
  return { map, cost };
}

export async function fetchKeywordDifficulty(keywords: string[], loc: Loc): Promise<{ map: Map<string, number>; cost: number }> {
  const map = new Map<string, number>();
  let cost = 0;
  for (const batch of chunk(keywords, 1000)) {
    const { results, cost: c } = await dfsResults("/v3/dataforseo_labs/google/bulk_keyword_difficulty/live", { keywords: batch, location_code: loc.location_code, language_code: loc.language_code }, { tool: loc.tool ?? "keyword-metrics", cacheSec: 7 * 86400 });
    cost += c;
    for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) if (it.keyword_difficulty != null) map.set(String(it.keyword), Number(it.keyword_difficulty));
  }
  return { map, cost };
}

export async function fetchSearchIntent(keywords: string[], loc: { language_code: string; tool?: string }): Promise<{ map: Map<string, { intent: string; probability: number; secondary: string[] }>; cost: number }> {
  const map = new Map<string, { intent: string; probability: number; secondary: string[] }>();
  let cost = 0;
  for (const batch of chunk(keywords, 1000)) {
    const { results, cost: c } = await dfsResults("/v3/dataforseo_labs/google/search_intent/live", { keywords: batch, language_code: loc.language_code }, { tool: loc.tool ?? "search-intent", cacheSec: 30 * 86400 });
    cost += c;
    for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) {
      const ki = (it.keyword_intent as { label: string; probability: number }) ?? { label: "", probability: 0 };
      const sec = ((it.secondary_keyword_intents as { label: string }[]) ?? []).map((s) => s.label);
      map.set(String(it.keyword), { intent: ki.label, probability: ki.probability, secondary: sec });
    }
  }
  return { map, cost };
}
