import { createReport, runJob, addItems } from "../reports";
import { fetchSerp } from "../serp";
import { pMap } from "../util";

export type PaaConfig = { name?: string; keywords: string[]; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; depth: number; method: "dfs" | "own_ip" | "proxies" };

export function startPaa(ws: number, c: PaaConfig) {
  const id = createReport(ws, "paa", c.name || `${c.keywords.length} keywords · PAA depth ${c.depth}`, c, c.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0, questions = 0;
    await pMap(c.keywords, async (kw) => {
      if (ctx.cancelled()) return;
      try {
        const serp = await fetchSerp(kw, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 10, paa_depth: c.depth, method: c.method, tool: "paa", cacheSec: 7 * 86400 });
        ctx.cost(serp.cost);
        // DataForSEO returns nested PAA items with expanded_element; depth levels aren't labeled, so we infer level by order of appearance.
        const rows = serp.paa.map((p, i) => ({ key: `${kw}::${p.question}`, data: { keyword: kw, question: p.question, level: i < 4 ? 1 : i < 12 ? 2 : i < 28 ? 3 : 4, url: p.url ?? null, domain: p.domain ?? null, title: p.title ?? null, order: i } }));
        addItems(id, "row", rows);
        questions += rows.length;
      } catch (e) { ctx.log(`${kw}: ${(e as Error).message}`); }
      done++; ctx.progress(done);
    }, c.method === "dfs" ? 5 : 1);
    return { questions };
  });
  return id;
}
