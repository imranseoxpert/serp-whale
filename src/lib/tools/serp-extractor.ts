import { createReport, runJob, addItems, getItems, upsertItem, addCost, appendLog } from "../reports";
import { fetchSerp } from "../serp";
import { dfsResults } from "../dataforseo";
import { chunk, pMap } from "../util";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { getSetting } from "../settings";

export type ExtractConfig = { name?: string; keywords: string[]; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; depth: number; method: "dfs" | "own_ip" | "proxies"; priority: 1 | 2; engine?: "google" | "bing" };

export function startExtract(ws: number, c: ExtractConfig) {
  const id = createReport(ws, "serp-extractor", c.name || `${c.keywords.length} keywords · SERP depth ${c.depth}`, c, c.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0;
    await pMap(c.keywords, async (kw) => {
      if (ctx.cancelled()) return;
      try {
        const s = await fetchSerp(kw, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: c.depth, method: c.method, engine: c.engine, tool: "serp-extractor", cacheSec: 3 * 86400 });
        ctx.cost(s.cost);
        upsertItem(id, "serp", kw, { keyword: kw, features: s.features, count: s.organic.length, check_url: s.check_url, items: s.organic.map((o) => ({ position: o.position, url: o.url, domain: o.domain, title: o.title, description: o.description })), ai_overview: s.ai_overview ? { refs: s.ai_overview.references.length } : null, paa: s.paa.map((p) => p.question) });
      } catch (e) { ctx.log(`${kw}: ${(e as Error).message}`); upsertItem(id, "serp", kw, { keyword: kw, error: (e as Error).message, items: [] }); }
      done++; ctx.progress(done);
    }, c.method === "dfs" ? 8 : 1);
    return { keywords: done };
  });
  return id;
}

export type UrlMetrics = { url: string; domain: string; page_rank: number | null; domain_rank: number | null; backlinks: number | null; referring_domains: number | null; traffic: number | null; keywords: number | null; spam_score?: number | null };

/** Backlink + traffic metrics for a set of URLs (used by SERP Extractor & SERP Clustering analysis). */
export async function analyzeUrls(urls: string[], o: { backlinks: boolean; traffic: boolean; location_code?: number; language_code?: string; tool?: string }): Promise<{ map: Map<string, UrlMetrics>; cost: number }> {
  const map = new Map<string, UrlMetrics>();
  const uniq = Array.from(new Set(urls.filter(Boolean)));
  for (const u of uniq) map.set(u, { url: u, domain: new URL(u).hostname.replace(/^www\./, ""), page_rank: null, domain_rank: null, backlinks: null, referring_domains: null, traffic: null, keywords: null });
  let cost = 0;
  const opts = { tool: o.tool ?? "serp-extractor", cacheSec: 7 * 86400 };
  if (o.backlinks) {
    for (const batch of chunk(uniq, 1000)) {
      const r1 = await dfsResults("/v3/backlinks/bulk_ranks/live", { targets: batch }, opts); cost += r1.cost;
      for (const r of r1.results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) { const m = map.get(String(it.target)); if (m) { m.page_rank = (it.rank as number) ?? null; } }
      const domains = Array.from(new Set(batch.map((u) => map.get(u)!.domain)));
      const r1d = await dfsResults("/v3/backlinks/bulk_ranks/live", { targets: domains }, opts); cost += r1d.cost;
      const dr = new Map<string, number>();
      for (const r of r1d.results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) dr.set(String(it.target), (it.rank as number) ?? 0);
      for (const u of batch) { const m = map.get(u)!; m.domain_rank = dr.get(m.domain) ?? null; }
      const r2 = await dfsResults("/v3/backlinks/bulk_backlinks/live", { targets: batch }, opts); cost += r2.cost;
      for (const r of r2.results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) { const m = map.get(String(it.target)); if (m) m.backlinks = (it.backlinks as number) ?? null; }
      const r3 = await dfsResults("/v3/backlinks/bulk_referring_domains/live", { targets: batch }, opts); cost += r3.cost;
      for (const r of r3.results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) { const m = map.get(String(it.target)); if (m) m.referring_domains = (it.referring_domains as number) ?? null; }
    }
  }
  if (o.traffic) {
    for (const batch of chunk(uniq, 1000)) {
      const r = await dfsResults("/v3/dataforseo_labs/google/bulk_traffic_estimation/live", { targets: batch, location_code: o.location_code ?? 2840, language_code: o.language_code ?? "en", item_types: ["organic"] }, opts); cost += r.cost;
      for (const res of r.results) for (const it of ((res.items as Record<string, unknown>[]) ?? [])) { const m = map.get(String(it.target)); const org = ((it.metrics as Record<string, unknown>)?.organic as Record<string, unknown>) ?? {}; if (m) { m.traffic = Math.round(Number(org.etv ?? 0)); m.keywords = (org.count as number) ?? null; } }
    }
  }
  return { map, cost };
}

export async function analyzeReport(id: number, o: { keywords?: string[]; backlinks: boolean; traffic: boolean }) {
  const report = (await import("../reports")).getReport(id)!;
  const c = JSON.parse(report.config) as ExtractConfig;
  const serps = getItems<{ keyword: string; items: { url: string }[] }>(id, "serp").filter((s) => !o.keywords || o.keywords.includes(s.keyword));
  const urls = serps.flatMap((s) => s.items.map((i) => i.url)).filter(Boolean);
  const existing = new Set(getItems<{ url: string }>(id, "url").map((u) => u.url));
  const todo = Array.from(new Set(urls)).filter((u) => !existing.has(u));
  const { map, cost } = await analyzeUrls(todo, { backlinks: o.backlinks, traffic: o.traffic, location_code: c.location_code, language_code: c.language_code });
  addItems(id, "url", Array.from(map.values()).map((m) => ({ key: m.url, data: m })));
  addCost(id, cost);
  appendLog(id, `Analyzed ${todo.length} URLs (backlinks: ${o.backlinks}, traffic: ${o.traffic}), cost $${cost.toFixed(4)}`);
  return { analyzed: todo.length, cost };
}

export async function metricsForReport(id: number, keywords?: string[], source?: MetricsSource) {
  const report = (await import("../reports")).getReport(id)!;
  const c = JSON.parse(report.config) as ExtractConfig;
  const kws = keywords ?? c.keywords;
  const src = source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
  const { map, cost } = await fetchKeywordMetrics(kws, src, { location_code: c.location_code, language_code: c.language_code, tool: "serp-extractor" });
  for (const k of kws) { const m = map.get(k.toLowerCase()); if (m) upsertItem(id, "metrics", k, { keyword: k, volume: m.volume, cpc: m.cpc, kd: m.kd, intent: m.intent, trend: m.trend }); }
  addCost(id, cost);
  appendLog(id, `Keyword metrics (${src}) for ${kws.length} keywords, cost $${cost.toFixed(4)}`);
  return { cost };
}
