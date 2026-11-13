import { createReport, runJob, addItems } from "../reports";
import { dfsResults } from "../dataforseo";
import { chunk, cleanDomain } from "../util";

export type BulkConfig = { name?: string; targets: string[]; backlinks: boolean; referring_domains: boolean; ranks: boolean; spam: boolean; new_lost: boolean; traffic: boolean; location_code: number; language_code: string };

export function startBulkAnalysis(ws: number, c: BulkConfig) {
  const targets = Array.from(new Set(c.targets.map((t) => t.trim()).filter(Boolean))).slice(0, 1000);
  const id = createReport(ws, "bulk-analysis", c.name || `${targets.length} targets · bulk analysis`, { ...c, targets }, targets.length);
  runJob(id, async (ctx) => {
    const rows = new Map<string, Record<string, unknown>>();
    for (const t of targets) rows.set(t, { target: t, domain: cleanDomain(t), is_url: /\//.test(t.replace(/^https?:\/\//, "")) });
    const opts = { tool: "bulk-analysis", cacheSec: 86400 };
    const apply = (results: Record<string, unknown>[], fn: (it: Record<string, unknown>, row: Record<string, unknown>) => void) => {
      for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) { const row = rows.get(String(it.target)) ?? Array.from(rows.values()).find((x) => cleanDomain(String(it.target)) === x.domain); if (row) fn(it, row); }
    };
    let done = 0;
    for (const batch of chunk(targets, 1000)) {
      if (ctx.cancelled()) break;
      if (c.backlinks) { const r = await dfsResults("/v3/backlinks/bulk_backlinks/live", { targets: batch }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { row.backlinks = it.backlinks; }); }
      if (c.referring_domains) { const r = await dfsResults("/v3/backlinks/bulk_referring_domains/live", { targets: batch }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { row.referring_domains = it.referring_domains; }); }
      if (c.ranks) { const r = await dfsResults("/v3/backlinks/bulk_ranks/live", { targets: batch }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { row.rank = it.rank; }); }
      if (c.spam) { const r = await dfsResults("/v3/backlinks/bulk_spam_score/live", { targets: batch }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { row.spam_score = it.spam_score; }); }
      if (c.new_lost) { const r = await dfsResults("/v3/backlinks/bulk_new_lost_backlinks/live", { targets: batch, date_from: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10) }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { row.new_backlinks = it.new_backlinks; row.lost_backlinks = it.lost_backlinks; }); }
      if (c.traffic) { const r = await dfsResults("/v3/dataforseo_labs/google/bulk_traffic_estimation/live", { targets: batch, location_code: c.location_code, language_code: c.language_code, item_types: ["organic", "paid"] }, opts); ctx.cost(r.cost); apply(r.results, (it, row) => { const m = (it.metrics as Record<string, Record<string, unknown>>) ?? {}; row.traffic = Math.round(Number(m.organic?.etv ?? 0)); row.keywords = m.organic?.count ?? 0; row.paid_traffic = Math.round(Number(m.paid?.etv ?? 0)); }); }
      done += batch.length; ctx.progress(done);
    }
    addItems(id, "row", Array.from(rows.values()).map((r) => ({ key: String(r.target), data: r })));
    return { targets: targets.length };
  });
  return id;
}
