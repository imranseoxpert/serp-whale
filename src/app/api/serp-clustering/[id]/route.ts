import { handler, body } from "@/lib/api";
import { recluster, addKeywordsAndDistribute, type KwIn } from "@/lib/tools/serp-clustering";
import { analyzeUrls } from "@/lib/tools/serp-extractor";
import { getItems, addItems, addCost, getReport } from "@/lib/reports";
import type { Algo } from "@/lib/cluster";

export const POST = handler(async (req, { params }) => {
  const id = Number(params.id);
  const b = await body<{ action: "recluster" | "distribute" | "analyze"; threshold?: number; algo?: Algo; strategy?: "volume" | "cpc"; target_domain?: string; keywords?: KwIn[]; top?: number; backlinks?: boolean; traffic?: boolean }>(req);
  if (b.action === "recluster") return recluster(id, { threshold: b.threshold, algo: b.algo, strategy: b.strategy, target_domain: b.target_domain });
  if (b.action === "distribute") return addKeywordsAndDistribute(id, b.keywords ?? []);
  if (b.action === "analyze") {
    const r = getReport(id)!; const c = JSON.parse(r.config);
    const serps = getItems<{ keyword: string; reused_from?: string; items: { url: string }[] }>(id, "serp").filter((s) => !s.reused_from);
    const urls = Array.from(new Set(serps.flatMap((s) => s.items.slice(0, b.top ?? 10).map((i) => i.url))));
    const have = new Set(getItems<{ url: string }>(id, "url").map((u) => u.url));
    const todo = urls.filter((u) => !have.has(u));
    const { map, cost } = await analyzeUrls(todo, { backlinks: b.backlinks ?? true, traffic: b.traffic ?? true, location_code: c.location_code, language_code: c.language_code, tool: "serp-clustering" });
    addItems(id, "url", Array.from(map.values()).map((m) => ({ key: m.url, data: m })));
    addCost(id, cost);
    return { analyzed: todo.length, cost };
  }
  throw new Error("Unknown action");
});
