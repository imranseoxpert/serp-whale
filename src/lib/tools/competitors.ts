import { dfsResults, dfsOne } from "../dataforseo";
import { cleanDomain } from "../util";

type Loc = { location_code: number; language_code: string };
const C = (tool: string) => ({ tool, cacheSec: 86400 });

/* ---------------- Traffic Analytics (DataForSEO Labs) ---------------- */

export async function trafficOverview(target: string, loc: Loc) {
  const t = cleanDomain(target);
  const [ov, hist] = await Promise.all([
    dfsResults("/v3/dataforseo_labs/google/domain_rank_overview/live", { target: t, ...loc }, C("traffic-analytics")),
    dfsResults("/v3/dataforseo_labs/google/historical_rank_overview/live", { target: t, ...loc }, C("traffic-analytics")),
  ]);
  const item = ((ov.results[0]?.items as Record<string, unknown>[]) ?? [])[0] ?? {};
  const metrics = (item.metrics as Record<string, Record<string, unknown>>) ?? {};
  const history = ((hist.results[0]?.items as Record<string, unknown>[]) ?? []).map((h) => ({ year: h.year, month: h.month, organic: (h.metrics as Record<string, Record<string, unknown>>)?.organic ?? {}, paid: (h.metrics as Record<string, Record<string, unknown>>)?.paid ?? {} }));
  return { target: t, organic: metrics.organic ?? {}, paid: metrics.paid ?? {}, history, cost: ov.cost + hist.cost };
}

export async function rankedKeywords(target: string, loc: Loc, o: { limit?: number; offset?: number; filters?: unknown[]; order_by?: string[]; item_types?: string[] } = {}) {
  const task: Record<string, unknown> = { target: cleanDomain(target), ...loc, limit: Math.min(1000, o.limit ?? 500), offset: o.offset ?? 0, order_by: o.order_by ?? ["ranked_serp_element.serp_item.etv,desc"], load_rank_absolute: true };
  if (o.filters?.length) task.filters = o.filters;
  if (o.item_types?.length) task.item_types = o.item_types;
  const { results, cost } = await dfsResults("/v3/dataforseo_labs/google/ranked_keywords/live", task, C("traffic-analytics"));
  const r = results[0] ?? {};
  const rows = ((r.items as Record<string, unknown>[]) ?? []).map((it) => {
    const kd = (it.keyword_data as Record<string, unknown>) ?? {};
    const ki = (kd.keyword_info as Record<string, unknown>) ?? {};
    const kp = (kd.keyword_properties as Record<string, unknown>) ?? {};
    const si = (kd.search_intent_info as Record<string, unknown>) ?? {};
    const se = ((it.ranked_serp_element as Record<string, unknown>)?.serp_item as Record<string, unknown>) ?? {};
    return { keyword: String(kd.keyword ?? ""), position: se.rank_absolute ?? se.rank_group ?? null, prev_position: (se.rank_changes as Record<string, unknown>)?.previous_rank_absolute ?? null, type: se.type, url: se.url ?? null, title: se.title ?? null, volume: ki.search_volume ?? null, cpc: ki.cpc ?? null, kd: kp.keyword_difficulty ?? null, intent: si.main_intent ?? null, etv: se.etv ?? null, trend: ki.monthly_searches ?? null, word_count: String(kd.keyword ?? "").split(/\s+/).length, serp_features: ((kd.serp_info as Record<string, unknown>)?.serp_item_types as string[]) ?? [] };
  });
  return { rows, total: r.total_count ?? rows.length, metrics: r.metrics ?? {}, cost };
}

export async function relevantPages(target: string, loc: Loc, limit = 200) {
  const { results, cost } = await dfsResults("/v3/dataforseo_labs/google/relevant_pages/live", { target: cleanDomain(target), ...loc, limit, order_by: ["metrics.organic.etv,desc"] }, C("traffic-analytics"));
  const rows = ((results[0]?.items as Record<string, unknown>[]) ?? []).map((it) => { const m = (it.metrics as Record<string, Record<string, unknown>>)?.organic ?? {}; return { page: it.page_address, etv: m.etv ?? 0, keywords: m.count ?? 0, pos_1: m.pos_1 ?? 0, pos_2_3: m.pos_2_3 ?? 0, pos_4_10: m.pos_4_10 ?? 0, pos_11_20: m.pos_11_20 ?? 0, is_new: m.is_new ?? 0, is_lost: m.is_lost ?? 0, is_up: m.is_up ?? 0, is_down: m.is_down ?? 0 }; });
  return { rows, cost };
}

export async function competitorsDomain(target: string, loc: Loc, limit = 100) {
  const { results, cost } = await dfsResults("/v3/dataforseo_labs/google/competitors_domain/live", { target: cleanDomain(target), ...loc, limit, exclude_top_domains: true, order_by: ["intersections,desc"] }, C("traffic-analytics"));
  const rows = ((results[0]?.items as Record<string, unknown>[]) ?? []).map((it) => { const m = (it.metrics as Record<string, Record<string, unknown>>)?.organic ?? {}; const f = (it.full_domain_metrics as Record<string, Record<string, unknown>>)?.organic ?? {}; return { domain: it.domain, avg_position: it.avg_position, intersections: it.intersections, sum_position: it.sum_position, common_etv: m.etv ?? 0, common_keywords: m.count ?? 0, total_etv: f.etv ?? 0, total_keywords: f.count ?? 0 }; });
  return { rows, cost };
}

export async function subdomains(target: string, loc: Loc) {
  const { results, cost } = await dfsResults("/v3/dataforseo_labs/google/subdomains/live", { target: cleanDomain(target), ...loc, limit: 100, order_by: ["metrics.organic.etv,desc"] }, C("traffic-analytics"));
  const rows = ((results[0]?.items as Record<string, unknown>[]) ?? []).map((it) => { const m = (it.metrics as Record<string, Record<string, unknown>>)?.organic ?? {}; return { subdomain: it.subdomain, etv: m.etv ?? 0, keywords: m.count ?? 0, pos_1: m.pos_1 ?? 0, pos_2_3: m.pos_2_3 ?? 0, pos_4_10: m.pos_4_10 ?? 0 }; });
  return { rows, cost };
}

/* ---------------- Content gap ---------------- */

export async function contentGap(mine: string, competitors: string[], loc: Loc, mode: "missing" | "shared" | "weak", limit = 500) {
  const out = new Map<string, Record<string, unknown>>();
  let cost = 0;
  for (const comp of competitors.slice(0, 5)) {
    const task: Record<string, unknown> = { target1: cleanDomain(comp), target2: cleanDomain(mine), ...loc, intersections: mode !== "missing", limit, order_by: ["first_domain_serp_element.etv,desc"] };
    if (mode === "weak") task.filters = [["second_domain_serp_element.rank_absolute", ">", 10]];
    const { results, cost: c } = await dfsResults("/v3/dataforseo_labs/google/domain_intersection/live", task, C("content-gap"));
    cost += c;
    for (const it of ((results[0]?.items as Record<string, unknown>[]) ?? [])) {
      const kd = (it.keyword_data as Record<string, unknown>) ?? {};
      const ki = (kd.keyword_info as Record<string, unknown>) ?? {};
      const kp = (kd.keyword_properties as Record<string, unknown>) ?? {};
      const a = (it.first_domain_serp_element as Record<string, unknown>) ?? {};
      const b = (it.second_domain_serp_element as Record<string, unknown>) ?? {};
      const kw = String(kd.keyword);
      const row = out.get(kw) ?? { keyword: kw, volume: ki.search_volume ?? null, cpc: ki.cpc ?? null, kd: kp.keyword_difficulty ?? null, intent: (kd.search_intent_info as Record<string, unknown>)?.main_intent ?? null, my_position: b.rank_absolute ?? null, my_url: b.url ?? null, competitors: {} as Record<string, { position: number; url: string; etv: number }>, competitor_count: 0, best_competitor_pos: null as number | null };
      (row.competitors as Record<string, unknown>)[cleanDomain(comp)] = { position: a.rank_absolute, url: a.url, etv: a.etv };
      row.competitor_count = Object.keys(row.competitors as Record<string, unknown>).length;
      const pos = Number(a.rank_absolute ?? 999);
      row.best_competitor_pos = row.best_competitor_pos == null ? pos : Math.min(row.best_competitor_pos as number, pos);
      out.set(kw, row);
    }
  }
  return { rows: Array.from(out.values()), cost };
}

/* ---------------- Backlinks ---------------- */

import { BACKLINK_FILTER_FIELDS, type Filter } from "../shared/backlink-filters";
export { BACKLINK_FILTER_FIELDS, type Filter };

export function buildFilters(filters: Filter[]): unknown[] | undefined {
  const parts: unknown[] = [];
  for (const f of filters) {
    if (f.field === "" || f.value === "" || f.value === undefined) continue;
    if (parts.length) parts.push("and");
    parts.push([f.field, f.op, f.value]);
  }
  return parts.length ? parts : undefined;
}

export async function backlinksSummary(target: string, includeSubdomains = true) {
  const t = cleanDomain(target);
  const [sum, nl, hist] = await Promise.all([
    dfsOne("/v3/backlinks/summary/live", { target: t, include_subdomains: includeSubdomains, internal_list_limit: 10, backlinks_status_type: "live" }, C("backlinks")),
    dfsOne("/v3/backlinks/timeseries_new_lost_summary/live", { target: t, include_subdomains: includeSubdomains, date_from: new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10), date_to: new Date().toISOString().slice(0, 10), group_range: "month" }, { tool: "backlinks", cacheSec: 86400, noThrow: true }),
    dfsOne("/v3/backlinks/history/live", { target: t, date_from: new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10), date_to: new Date().toISOString().slice(0, 10) }, { tool: "backlinks", cacheSec: 86400, noThrow: true }),
  ]);
  return { target: t, summary: sum.result ?? {}, new_lost: ((nl.result as { items?: unknown[] } | null)?.items ?? []), history: ((hist.result as { items?: unknown[] } | null)?.items ?? []), cost: sum.cost + nl.cost + hist.cost };
}

export async function backlinksList(target: string, o: { mode?: "as_is" | "one_per_domain" | "one_per_anchor"; filters?: Filter[]; order_by?: string[]; limit?: number; offset?: number; include_subdomains?: boolean; status?: "live" | "lost" | "all" }) {
  const task: Record<string, unknown> = { target: o.include_subdomains === false ? cleanDomain(target) : cleanDomain(target), mode: o.mode ?? "one_per_domain", limit: Math.min(1000, o.limit ?? 200), offset: o.offset ?? 0, order_by: o.order_by ?? ["rank,desc"], include_subdomains: o.include_subdomains ?? true, backlinks_status_type: o.status ?? "live" };
  const f = buildFilters(o.filters ?? []); if (f) task.filters = f;
  const { results, cost } = await dfsResults("/v3/backlinks/backlinks/live", task, C("backlinks"));
  const r = results[0] ?? {};
  return { rows: (r.items as Record<string, unknown>[]) ?? [], total: r.total_count ?? 0, cost };
}

export async function referringDomains(target: string, o: { filters?: Filter[]; order_by?: string[]; limit?: number; offset?: number; include_subdomains?: boolean }) {
  const task: Record<string, unknown> = { target: cleanDomain(target), limit: Math.min(1000, o.limit ?? 200), offset: o.offset ?? 0, order_by: o.order_by ?? ["rank,desc"], include_subdomains: o.include_subdomains ?? true, backlinks_status_type: "live" };
  const f = buildFilters(o.filters ?? []); if (f) task.filters = f;
  const { results, cost } = await dfsResults("/v3/backlinks/referring_domains/live", task, C("backlinks"));
  const r = results[0] ?? {};
  return { rows: (r.items as Record<string, unknown>[]) ?? [], total: r.total_count ?? 0, cost };
}

export async function anchors(target: string, limit = 200) {
  const { results, cost } = await dfsResults("/v3/backlinks/anchors/live", { target: cleanDomain(target), limit, order_by: ["backlinks,desc"], include_subdomains: true }, C("backlinks"));
  const r = results[0] ?? {};
  return { rows: (r.items as Record<string, unknown>[]) ?? [], total: r.total_count ?? 0, cost };
}

export async function domainPages(target: string, limit = 200) {
  const { results, cost } = await dfsResults("/v3/backlinks/domain_pages_summary/live", { target: cleanDomain(target), limit, order_by: ["backlinks,desc"], include_subdomains: true }, C("backlinks"));
  const r = results[0] ?? {};
  return { rows: (r.items as Record<string, unknown>[]) ?? [], total: r.total_count ?? 0, cost };
}

export async function backlinkCompetitors(target: string, limit = 50) {
  const { results, cost } = await dfsResults("/v3/backlinks/competitors/live", { target: cleanDomain(target), limit, order_by: ["rank,desc"], exclude_large_domains: true }, C("backlinks"));
  const r = results[0] ?? {};
  return { rows: (r.items as Record<string, unknown>[]) ?? [], total: r.total_count ?? 0, cost };
}

export async function backlinkGap(mine: string, competitors: string[], o: { mode: "any" | "all"; limit?: number; offset?: number; filters?: Filter[] }) {
  const targets: Record<string, string> = {};
  competitors.slice(0, 20).forEach((c, i) => { targets[String(i + 1)] = cleanDomain(c); });
  const task: Record<string, unknown> = { targets, exclude_targets: [cleanDomain(mine)], limit: Math.min(1000, o.limit ?? 200), offset: o.offset ?? 0, order_by: ["1.rank,desc"], exclude_internal_backlinks: true, intersection_mode: o.mode === "all" ? "all" : "partial" };
  const f = buildFilters(o.filters ?? []); if (f) task.filters = f;
  const { results, cost } = await dfsResults("/v3/backlinks/domain_intersection/live", task, C("backlink-gap"));
  const r = results[0] ?? {};
  const rows = ((r.items as Record<string, unknown>[]) ?? []).map((it) => {
    const inter = ((it.domain_intersection as Record<string, Record<string, unknown>>) ?? it) as Record<string, Record<string, unknown>>;
    const row: Record<string, unknown> = { domain: "", rank: 0, competitor_count: 0 };
    for (const [k, d] of Object.entries(inter)) {
      if (!/^\d+$/.test(k) || !d || typeof d !== "object") continue;
      row.domain = row.domain || d.target;
      row[`c${k}`] = { domain: targets[k], backlinks: d.backlinks, rank: d.rank, first_seen: d.first_seen, spam: d.backlinks_spam_score };
      row.rank = Math.max(Number(row.rank ?? 0), Number(d.rank ?? 0));
      row.competitor_count = Number(row.competitor_count) + 1;
    }
    return row;
  });
  return { rows, targets, total: r.total_count ?? 0, cost };
}
