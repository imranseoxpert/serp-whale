import { createReport, runJob, addItems, getItems, upsertItem } from "../reports";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { dfsResults } from "../dataforseo";
import { pMap, chunk } from "../util";
import { getSetting } from "../settings";

import { AMAZON_STORES, QUESTION_MODIFIERS, expandSeed, type Engine } from "../shared/autocomplete";
export { AMAZON_STORES, QUESTION_MODIFIERS, expandSeed, type Engine };

async function fetchJson(url: string, headers: Record<string, string> = {}) {
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", ...headers }, signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return null; }
}

export async function suggest(q: string, engine: Engine, o: { gl?: string; hl?: string; amazon?: string }): Promise<string[]> {
  try {
    if (engine === "google" || engine === "youtube") {
      const u = new URL("https://suggestqueries.google.com/complete/search");
      u.searchParams.set("client", "firefox"); u.searchParams.set("q", q); u.searchParams.set("hl", o.hl ?? "en"); u.searchParams.set("gl", (o.gl ?? "us").toLowerCase());
      if (engine === "youtube") u.searchParams.set("ds", "yt");
      const j = await fetchJson(u.toString());
      return Array.isArray(j?.[1]) ? (j[1] as unknown[]).map((s) => (Array.isArray(s) ? String(s[0]) : String(s))) : [];
    }
    if (engine === "bing") {
      const u = new URL("https://api.bing.com/osjson.aspx");
      u.searchParams.set("query", q); u.searchParams.set("mkt", `${o.hl ?? "en"}-${(o.gl ?? "US").toUpperCase()}`);
      const j = await fetchJson(u.toString());
      return Array.isArray(j?.[1]) ? (j[1] as string[]) : [];
    }
    const store = AMAZON_STORES[o.amazon ?? "US"] ?? AMAZON_STORES.US;
    const u = new URL(`https://${store.host}/api/2017/suggestions`);
    u.searchParams.set("mid", store.mid); u.searchParams.set("alias", "aps"); u.searchParams.set("prefix", q); u.searchParams.set("limit", "11"); u.searchParams.set("suggestion-type", "KEYWORD");
    const j = await fetchJson(u.toString());
    return Array.isArray(j?.suggestions) ? (j.suggestions as { value: string }[]).map((s) => s.value) : [];
  } catch {
    return [];
  }
}

export type AutoConfig = { name?: string; seeds: string[]; engine: Engine; location_code: number; location_name: string; country_iso: string; language_code: string; amazon_store?: string; letters: boolean; questions: boolean; exclude: string[]; workers: number; metrics?: boolean; source?: MetricsSource };

export function startAutocomplete(ws: number, c: AutoConfig) {
  const lookups = c.seeds.flatMap((s) => expandSeed(s, c).map((q) => ({ seed: s, q })));
  const id = createReport(ws, "autocomplete", c.name || `${c.seeds.length} seeds · ${c.engine}`, c, lookups.length);
  runJob(id, async (ctx) => {
    const found = new Map<string, { seed: string; pattern?: string }>();
    let done = 0, failures = 0, excluded = 0;
    const ex = c.exclude.map((e) => e.toLowerCase()).filter(Boolean);
    const patterns = c.seeds.filter((s) => s.includes("*")).map((s) => new RegExp("^" + s.toLowerCase().split("*").map((p) => p.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+") + "$"));
    await pMap(lookups, async (l) => {
      if (ctx.cancelled()) return;
      const res = await suggest(l.q, c.engine, { gl: c.country_iso, hl: c.language_code, amazon: c.amazon_store });
      if (!res.length) failures++;
      for (const s of res) {
        const k = s.toLowerCase().trim();
        if (!k || found.has(k)) continue;
        if (ex.some((e) => new RegExp(`\\b${e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(k))) { excluded++; continue; }
        if (patterns.length && l.seed.includes("*") && !patterns.some((p) => p.test(k))) continue;
        found.set(k, { seed: l.seed });
      }
      done++;
      if (done % 25 === 0) ctx.progress(done);
    }, Math.max(1, Math.min(50, c.workers || 5)));
    ctx.progress(done);
    ctx.log(`${lookups.length} lookups, ${failures} empty, ${excluded} removed by exclusions, ${found.size} unique suggestions`);
    addItems(id, "row", Array.from(found).map(([k, v]) => ({ key: k, data: { keyword: k, seed: v.seed, seed_type: v.seed.includes("*") ? "template" : "typed", word_count: k.split(/\s+/).length } })));
    if (c.metrics) await checkAutocompleteMetrics(id, c);
    return { suggestions: found.size, lookups: lookups.length, failures, excluded };
  });
  return id;
}

export async function checkAutocompleteMetrics(id: number, c: AutoConfig, amazonVolume = false) {
  const items = getItems<{ keyword: string; amazon_volume?: number }>(id, "row");
  const { addCost, appendLog } = await import("../reports");
  if (amazonVolume) {
    let cost = 0;
    for (const batch of chunk(items.filter((i) => i.amazon_volume == null), 1000)) {
      const { results, cost: cst } = await dfsResults("/v3/dataforseo_labs/amazon/bulk_search_volume/live", { keywords: batch.map((i) => i.keyword), location_code: c.location_code, language_code: c.language_code }, { tool: "autocomplete", cacheSec: 30 * 86400 });
      cost += cst;
      const m = new Map<string, number>();
      for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) m.set(String(it.keyword), Number((it.keyword_info as Record<string, unknown>)?.search_volume ?? 0));
      for (const it of batch) { const { _id, _key, ...rest } = it; void _id; upsertItem(id, "row", _key!, { ...rest, amazon_volume: m.get(it.keyword) ?? null }); }
    }
    addCost(id, cost); appendLog(id, `Amazon volume checked, cost $${cost.toFixed(4)}`);
    return;
  }
  const src = c.source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
  const { map, cost } = await fetchKeywordMetrics(items.map((i) => i.keyword), src, { location_code: c.location_code, language_code: c.language_code, tool: "autocomplete" });
  for (const it of items) { const m = map.get(it.keyword); const { _id, _key, ...rest } = it; void _id; upsertItem(id, "row", _key!, { ...rest, volume: m?.volume ?? null, cpc: m?.cpc ?? null, kd: m?.kd ?? null, intent: m?.intent ?? null, trend: m?.trend ?? null }); }
  addCost(id, cost); appendLog(id, `Metrics checked (${src}), cost $${cost.toFixed(4)}`);
}
