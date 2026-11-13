import { dfsResults } from "../dataforseo";

export type KwRow = { keyword: string; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; competition: number | null; trend: { year: number; month: number; search_volume: number }[] | null; mom: number | null; serp_count?: number | null; word_count: number };

const Q_RE = /^(how|what|why|when|where|who|which|whom|whose|can|could|does|do|did|is|are|was|were|should|will|would|vs)\b/i;

function fromLabsItem(it: Record<string, unknown>): KwRow {
  const kd = (it.keyword_data as Record<string, unknown>) ?? it;
  const ki = (kd.keyword_info as Record<string, unknown>) ?? {};
  const kp = (kd.keyword_properties as Record<string, unknown>) ?? {};
  const si = (kd.search_intent_info as Record<string, unknown>) ?? {};
  const trend = Array.isArray(ki.monthly_searches) ? (ki.monthly_searches as { year: number; month: number; search_volume: number }[]) : null;
  let mom: number | null = null;
  if (trend && trend.length >= 2) {
    const sorted = [...trend].sort((a, b) => a.year - b.year || a.month - b.month);
    const last = sorted[sorted.length - 1].search_volume, prev = sorted[sorted.length - 2].search_volume;
    mom = prev ? (last - prev) / prev : null;
  }
  const keyword = String(kd.keyword ?? it.keyword ?? "");
  return { keyword, volume: (ki.search_volume as number) ?? null, cpc: (ki.cpc as number) ?? null, kd: (kp.keyword_difficulty as number) ?? null, intent: (si.main_intent as string) ?? null, competition: (ki.competition as number) ?? null, trend, mom, serp_count: ((kd.serp_info as Record<string, unknown>)?.se_results_count as number) ?? null, word_count: keyword.split(/\s+/).filter(Boolean).length };
}

export async function explore(o: { seed: string; mode: "suggestions" | "related" | "ideas" | "questions" | "longtail"; engine: "google" | "bing"; location_code: number; language_code: string; limit: number; ws?: number }): Promise<{ rows: KwRow[]; cost: number; seedRow: KwRow | null }> {
  if (o.engine === "bing") return exploreBing(o);
  const base = `/v3/dataforseo_labs/google`;
  const common = { location_code: o.location_code, language_code: o.language_code, limit: Math.min(1000, o.limit), include_serp_info: false };
  const opts = { tool: "keyword-explorer", cacheSec: 86400 };
  let rows: KwRow[] = [];
  let cost = 0;
  if (o.mode === "related" && o.engine === "google") {
    const { results, cost: c } = await dfsResults(`${base}/related_keywords/live`, { keyword: o.seed, depth: 2, ...common }, opts);
    cost += c;
    for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) rows.push(fromLabsItem(it));
  } else if (o.mode === "ideas") {
    const { results, cost: c } = await dfsResults(`${base}/keyword_ideas/live`, { keywords: [o.seed], ...common }, opts);
    cost += c;
    for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) rows.push(fromLabsItem(it));
  } else {
    const task: Record<string, unknown> = { keyword: o.seed, include_seed_keyword: true, ...common };
    if (o.mode === "questions") task.filters = [["keyword", "regex", "^(how|what|why|when|where|who|which|can|does|do|is|are|should|will|would) "]];
    if (o.mode === "longtail") { task.filters = [["keyword_properties.words_count", ">=", 4]]; task.order_by = ["keyword_info.search_volume,desc"]; }
    const { results, cost: c } = await dfsResults(`${base}/keyword_suggestions/live`, task, opts);
    cost += c;
    for (const r of results) {
      const seedItem = r.seed_keyword_data as Record<string, unknown> | null;
      if (seedItem) rows.push(fromLabsItem(seedItem));
      for (const it of ((r.items as Record<string, unknown>[]) ?? [])) rows.push(fromLabsItem(it));
    }
    if (o.mode === "questions") rows = rows.filter((r) => Q_RE.test(r.keyword));
    if (o.mode === "longtail") rows = rows.filter((r) => r.word_count >= 4).slice(0, o.limit);
  }
  const seen = new Set<string>();
  rows = rows.filter((r) => r.keyword && !seen.has(r.keyword) && seen.add(r.keyword));
  const seedRow = rows.find((r) => r.keyword.toLowerCase() === o.seed.toLowerCase()) ?? null;
  return { rows, cost, seedRow };
}

async function exploreBing(o: { seed: string; mode: string; location_code: number; language_code: string; limit: number }): Promise<{ rows: KwRow[]; cost: number; seedRow: KwRow | null }> {
  const lang = ["en", "fr", "de"].includes(o.language_code) ? o.language_code : "en";
  const { results, cost } = await dfsResults("/v3/keywords_data/bing/keywords_for_keywords/live", { keywords: [o.seed], location_code: o.location_code, language_code: lang, sort_by: "search_volume" }, { tool: "keyword-explorer", cacheSec: 86400 });
  let rows: KwRow[] = results.map((r) => { const trend = (r.monthly_searches as { year: number; month: number; search_volume: number }[] | null) ?? null; const sorted = trend ? [...trend].sort((a, b) => a.year - b.year || a.month - b.month) : []; const last = sorted[sorted.length - 1]?.search_volume, prev = sorted[sorted.length - 2]?.search_volume; const keyword = String(r.keyword); return { keyword, volume: (r.search_volume as number) ?? null, cpc: (r.cpc as number) ?? null, kd: null, intent: null, competition: (r.competition as number) ?? null, trend, mom: prev ? (last - prev) / prev : null, word_count: keyword.split(/\s+/).length }; });
  if (o.mode === "questions") rows = rows.filter((r) => Q_RE.test(r.keyword));
  if (o.mode === "longtail") rows = rows.filter((r) => r.word_count >= 4);
  rows = rows.slice(0, o.limit);
  return { rows, cost, seedRow: rows.find((r) => r.keyword === o.seed.toLowerCase()) ?? null };
}

export async function overview(o: { keywords: string[]; engine: "google" | "bing"; location_code: number; language_code: string }): Promise<{ rows: KwRow[]; cost: number }> {
  const { results, cost } = await dfsResults(`/v3/dataforseo_labs/${o.engine}/keyword_overview/live`, { keywords: o.keywords.slice(0, 700), location_code: o.location_code, language_code: o.language_code, include_serp_info: true }, { tool: "keyword-explorer", cacheSec: 86400 });
  const rows: KwRow[] = [];
  for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) rows.push(fromLabsItem(it));
  return { rows, cost };
}
