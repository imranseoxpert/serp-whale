import { createReport, runJob, addItems, getItems, updateReport, getReport, addCost } from "../reports";
import { dfsResults, dfsOne } from "../dataforseo";
import { domainOf, cleanDomain } from "../util";

export type AvConfig = { name?: string; brand: { name: string; website?: string; variants: string[]; context?: string }; competitors: string[]; location_code: number | null; location_name: string; language_code: string; window_days: number; platforms: ("google" | "chat_gpt")[]; exclude_branded: boolean; topic?: string; limit?: number };
export type Answer = { platform: string; question: string; answer: string; brands_named: string[]; sources: { url: string; domain: string; title?: string }[]; ai_search_volume: number | null; monthly: { year: number; month: number; search_volume: number }[]; first: string | null; last: string | null; fanout: string[]; brand_entities: string[] };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text: string, names: string[]) => names.some((n) => new RegExp(`(?<![\\w])${esc(n)}(?![\\w])`, "i").test(text));

function cutoff(days: number) { return days > 0 ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace("T", " ") + " +00:00" : null; }

async function searchAnswers(platform: string, c: AvConfig, keyword: string, extraFilters: unknown[] = []): Promise<{ items: Answer[]; cost: number }> {
  const task: Record<string, unknown> = { target: [{ keyword, search_scope: ["answer"], match_type: "word_match" }], platform, language_code: c.language_code, limit: Math.min(1000, Math.max(10, c.limit ?? 200)), order_by: ["ai_search_volume,desc"] };
  if (c.location_code) task.location_code = c.location_code;
  const filters: unknown[] = [];
  const cut = cutoff(c.window_days);
  if (cut) filters.push(["last_response_at", ">=", cut]);
  if (c.topic) { if (filters.length) filters.push("and"); filters.push(["question", "like", `%${c.topic}%`]); }
  for (const f of extraFilters) { if (filters.length) filters.push("and"); filters.push(f); }
  if (filters.length) task.filters = filters;
  const { results, cost } = await dfsResults("/v3/ai_optimization/llm_mentions/search/live", task, { tool: "ai-visibility", cacheSec: 7 * 86400 });
  const items: Answer[] = [];
  for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) {
    items.push({ platform: String(it.platform ?? platform), question: String(it.question ?? ""), answer: String(it.answer ?? ""), brands_named: [], sources: (((it.sources as Record<string, unknown>[]) ?? [])).filter((s) => s.url).map((s) => ({ url: String(s.url), domain: String(s.domain ?? domainOf(String(s.url))), title: (s.title as string) ?? undefined })), ai_search_volume: (it.ai_search_volume as number) ?? null, monthly: ((it.monthly_searches as { year: number; month: number; search_volume: number }[]) ?? []), first: (it.first_response_at as string) ?? null, last: (it.last_response_at as string) ?? null, fanout: (it.fan_out_queries as string[]) ?? [], brand_entities: (((it.brand_entities as Record<string, unknown>[]) ?? [])).map((b) => String(b.title)) });
  }
  return { items, cost };
}

/** DataForSEO LLM Mentions pricing: $0.10 per request + $0.001 per returned row. */
export function estimateAvCost(c: Pick<AvConfig, "platforms" | "competitors" | "limit"> & { variants: number; website: boolean }) {
  const rows = Math.min(1000, Math.max(10, c.limit ?? 200));
  const requests = c.platforms.length * (1 + Math.min(2, c.variants) + c.competitors.length) + (c.website ? c.platforms.length : 0);
  return { requests, max: Number((requests * (0.1 + 0.001 * rows) + 0.01).toFixed(2)) };
}

export function startAiVisibility(ws: number, c: AvConfig) {
  const id = createReport(ws, "ai-visibility", c.name || `${c.brand.name} · AI visibility`, c, c.platforms.length * (1 + c.competitors.length));
  runJob(id, async (ctx) => {
    const allBrands = [{ name: c.brand.name, variants: c.brand.variants }, ...c.competitors.map((n) => ({ name: n, variants: [] as string[] }))];
    const seen = new Map<string, Answer>();
    let done = 0;
    for (const platform of c.platforms) {
      for (const b of allBrands) {
        if (ctx.cancelled()) break;
        const names = [b.name, ...b.variants].filter(Boolean);
        for (const n of names.slice(0, 2)) {
          const { items, cost } = await searchAnswers(platform, c, n);
          ctx.cost(cost);
          for (const it of items) {
            if (c.exclude_branded && allBrands.some((bb) => [bb.name, ...bb.variants].some((v) => v && it.question.toLowerCase().includes(v.toLowerCase())))) continue;
            const key = `${it.platform}::${it.question}`;
            const ex = seen.get(key) ?? it;
            ex.brands_named = allBrands.filter((bb) => mentions(it.answer, [bb.name, ...bb.variants].filter(Boolean))).map((bb) => bb.name);
            seen.set(key, ex);
          }
          ctx.log(`${platform} · "${n}": ${items.length} answers ($${cost.toFixed(3)})`);
        }
        done++; ctx.progress(done);
      }
    }
    addItems(id, "answer", Array.from(seen.values()).map((a) => ({ key: `${a.platform}::${a.question}`, data: a })));
    // citations for brand websites
    const sites = [c.brand.website, ...[]].filter(Boolean) as string[];
    for (const site of sites) for (const platform of c.platforms) {
      try {
        const task: Record<string, unknown> = { target: [{ domain: cleanDomain(site), search_scope: ["sources"], include_subdomains: true }], platform, language_code: c.language_code, limit: Math.min(1000, Math.max(10, c.limit ?? 200)), order_by: ["ai_search_volume,desc"] };
        if (c.location_code) task.location_code = c.location_code;
        const cut = cutoff(c.window_days); if (cut) task.filters = [["last_response_at", ">=", cut]];
        const { results, cost } = await dfsResults("/v3/ai_optimization/llm_mentions/search/live", task, { tool: "ai-visibility", cacheSec: 7 * 86400 });
        ctx.cost(cost);
        const pages = new Map<string, { url: string; count: number; volume: number; questions: string[] }>();
        for (const r of results) for (const it of ((r.items as Record<string, unknown>[]) ?? [])) for (const s of ((it.sources as Record<string, unknown>[]) ?? [])) { const d = String(s.domain ?? domainOf(String(s.url ?? ""))); if (d === cleanDomain(site) || d.endsWith("." + cleanDomain(site))) { const p = pages.get(String(s.url)) ?? { url: String(s.url), count: 0, volume: 0, questions: [] }; p.count++; p.volume += Number(it.ai_search_volume ?? 0); if (p.questions.length < 20) p.questions.push(String(it.question)); pages.set(String(s.url), p); } }
        addItems(id, "cited_page", Array.from(pages.values()).map((p) => ({ key: `${platform}::${p.url}`, data: { ...p, platform } })));
      } catch (e) { ctx.log(`citations ${platform}: ${(e as Error).message}`); }
    }
    // AI search demand for brand name
    try {
      const { result, cost } = await dfsOne("/v3/ai_optimization/ai_keyword_data/keywords_search_volume/live", { keywords: [c.brand.name, ...c.competitors].slice(0, 20).map((s) => s.toLowerCase()), location_code: c.location_code ?? 2840, language_code: c.language_code }, { tool: "ai-visibility", cacheSec: 7 * 86400 });
      ctx.cost(cost);
      addItems(id, "demand", (((result?.items as Record<string, unknown>[]) ?? [])).map((it) => ({ key: String(it.keyword), data: { keyword: it.keyword, ai_search_volume: it.ai_search_volume, monthly: it.ai_monthly_searches } })));
    } catch (e) { ctx.log(`AI demand: ${(e as Error).message}`); }
    return summarize(id);
  });
  return id;
}

export function summarize(id: number) {
  const r = getReport(id)!; const c = JSON.parse(r.config) as AvConfig;
  const answers = getItems<Answer>(id, "answer");
  const brands = [c.brand.name, ...c.competitors];
  const perPlatform: Record<string, Record<string, number>> = {};
  for (const a of answers) { perPlatform[a.platform] ??= {}; for (const b of a.brands_named) perPlatform[a.platform][b] = (perPlatform[a.platform][b] ?? 0) + 1; }
  const totalMentions = answers.reduce((s, a) => s + a.brands_named.length, 0) || 1;
  const share = brands.map((b) => ({ brand: b, mentions: answers.filter((a) => a.brands_named.includes(b)).length, share: Number(((answers.filter((a) => a.brands_named.includes(b)).length / totalMentions) * 100).toFixed(1)) })).sort((a, b) => b.mentions - a.mentions);
  const rank = share.findIndex((s) => s.brand === c.brand.name) + 1;
  const rivals = c.competitors.map((comp) => ({ competitor: comp, they_win: answers.filter((a) => a.brands_named.includes(comp) && !a.brands_named.includes(c.brand.name)).length, both: answers.filter((a) => a.brands_named.includes(comp) && a.brands_named.includes(c.brand.name)).length, you_win: answers.filter((a) => !a.brands_named.includes(comp) && a.brands_named.includes(c.brand.name)).length }));
  const months = new Map<string, Record<string, number>>();
  for (const a of answers) { const m = (a.last ?? a.first ?? "").slice(0, 7); if (!m) continue; const row = months.get(m) ?? {}; for (const b of a.brands_named) row[b] = (row[b] ?? 0) + 1; months.set(m, row); }
  const overTime = Array.from(months).sort(([a], [b]) => a.localeCompare(b)).map(([month, row]) => ({ month, ...row }));
  const cites = new Map<string, Record<string, number>>();
  for (const a of answers) for (const s of a.sources) { const row = cites.get(s.domain) ?? {}; for (const b of a.brands_named) row[b] = (row[b] ?? 0) + 1; row.__total = (row.__total ?? 0) + 1; cites.set(s.domain, row); }
  const sourcesByBrand = Array.from(cites).map(([domain, row]) => ({ domain, ...row } as Record<string, unknown> & { domain: string; __total?: number })).sort((a, b) => (b.__total ?? 0) - (a.__total ?? 0)).slice(0, 200);
  const summary = { answers: answers.length, share, rank, low_data: share.reduce((s, x) => s + x.mentions, 0) < 30, rivals, overTime, sourcesByBrand, mentions: share.find((s) => s.brand === c.brand.name)?.mentions ?? 0, citations: getItems<{ count: number }>(id, "cited_page").reduce((s, p) => s + Number(p.count), 0), demand: getItems(id, "demand") };
  updateReport(id, { summary: { answers: summary.answers, rank: summary.rank, mentions: summary.mentions, share: summary.share.find((s) => s.brand === c.brand.name)?.share ?? 0 } });
  return summary;
}

export async function suggestCompetitors(website: string, loc: { location_code: number; language_code: string }) {
  const { results, cost } = await dfsResults("/v3/dataforseo_labs/google/competitors_domain/live", { target: cleanDomain(website), ...loc, limit: 8, exclude_top_domains: true }, { tool: "ai-visibility", cacheSec: 7 * 86400 });
  return { domains: (((results[0]?.items as Record<string, unknown>[]) ?? [])).map((i) => String(i.domain)), cost };
}

export async function brandFromWebsite(website: string): Promise<string> {
  try {
    const r = await fetch(website.startsWith("http") ? website : "https://" + website, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
    const html = await r.text();
    const og = html.match(/property=["']og:site_name["'][^>]*content=["']([^"']+)/i)?.[1] || html.match(/content=["']([^"']+)["'][^>]*property=["']og:site_name/i)?.[1];
    if (og) return og.trim();
    const title = html.match(/<title[^>]*>([^<]+)/i)?.[1] ?? "";
    return (title.split(/[|–—-]/)[0] || cleanDomain(website).split(".")[0]).trim();
  } catch { return cleanDomain(website).split(".")[0]; }
}

export { addCost };
