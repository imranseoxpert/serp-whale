import { createReport, runJob, addItems } from "../reports";
import { fetchKeywordMetrics, fetchSearchIntent, type MetricsSource } from "../keyword-metrics";
import { chunk } from "../util";

export function startBulkMetrics(ws: number, o: { name?: string; keywords: string[]; source: MetricsSource; location_code: number; location_name: string; language_code: string; intent: boolean }) {
  const id = createReport(ws, "bulk-keyword-metrics", o.name || `${o.keywords.length} keywords · ${o.source}`, o, o.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0;
    for (const batch of chunk(o.keywords, 700)) {
      if (ctx.cancelled()) break;
      const { map, cost } = await fetchKeywordMetrics(batch, o.source, { location_code: o.location_code, language_code: o.language_code, tool: "bulk-keyword-metrics" });
      ctx.cost(cost);
      let intents = new Map<string, { intent: string }>();
      if (o.intent && o.source !== "labs") { const r = await fetchSearchIntent(batch, { language_code: o.language_code, tool: "bulk-keyword-metrics" }); ctx.cost(r.cost); intents = r.map; }
      addItems(id, "row", batch.map((k) => { const m = map.get(k.toLowerCase()); return { key: k, data: { keyword: k, volume: m?.volume ?? null, cpc: m?.cpc ?? null, kd: m?.kd ?? null, intent: m?.intent ?? intents.get(k.toLowerCase())?.intent ?? null, competition: m?.competition ?? null, trend: m?.trend ?? null, source: o.source, found: !!m } }; }));
      done += batch.length;
      ctx.progress(done);
      ctx.log(`Checked ${done}/${o.keywords.length} (cost so far $${cost.toFixed(4)})`);
    }
    return { checked: done };
  });
  return id;
}

export function startSearchIntent(ws: number, o: { name?: string; keywords: string[]; language_code: string }) {
  const id = createReport(ws, "search-intent", o.name || `${o.keywords.length} keywords · intent`, o, o.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0;
    for (const batch of chunk(o.keywords, 1000)) {
      if (ctx.cancelled()) break;
      const { map, cost } = await fetchSearchIntent(batch, { language_code: o.language_code, tool: "search-intent" });
      ctx.cost(cost);
      addItems(id, "row", batch.map((k) => { const m = map.get(k.toLowerCase()); return { key: k, data: { keyword: k, intent: m?.intent ?? null, probability: m?.probability ?? null, secondary: m?.secondary ?? [] } }; }));
      done += batch.length; ctx.progress(done);
    }
    const counts: Record<string, number> = {};
    for (const it of (await import("../reports")).getItems<{ intent: string | null }>(id, "row")) counts[it.intent ?? "unknown"] = (counts[it.intent ?? "unknown"] ?? 0) + 1;
    return counts;
  });
  return id;
}
