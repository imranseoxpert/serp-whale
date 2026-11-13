import { handler, body, num } from "@/lib/api";
import { performance, cannibalization, syncProperty, inspect, inspections, sitemaps, submitSitemap, topicClusters, internalLinkSuggestions, submitIndexing, getProperty, type Filters } from "@/lib/tools/gsc";
import { daysAgoIso } from "@/lib/util";
import { getDb } from "@/lib/db";

export const GET = handler(async (req, { params, ws }) => {
  const id = Number(params.id); const u = new URL(req.url); const g = (k: string) => u.searchParams.get(k) ?? undefined;
  const from = g("from") ?? daysAgoIso(90), to = g("to") ?? daysAgoIso(2);
  switch (g("view")) {
    case "cannibalization": return cannibalization(id, from, to, num(g("min"), 50));
    case "inspections": return inspections(id);
    case "sitemaps": return sitemaps(id);
    case "topics": return topicClusters(id, ws, from, to, Number(g("threshold") ?? 0.8));
    case "logs": return getDb().prepare("SELECT * FROM run_logs WHERE owner_type='gsc' AND owner_id=? ORDER BY id DESC LIMIT 50").all(id);
    default: return performance(id, { from, to, query: g("query"), queryMode: g("queryMode") as Filters["queryMode"], page: g("page"), pageMode: g("pageMode") as Filters["pageMode"], minImpressions: num(g("minImpressions"), 0), posMin: num(g("posMin"), 0) || undefined, posMax: num(g("posMax"), 0) || undefined });
  }
});
export const POST = handler(async (req, { params, ws }) => {
  const id = Number(params.id); const b = await body<{ action: string; urls?: string[]; feed?: string; full?: boolean; sitemapUrls?: string[]; from?: string; to?: string; type?: "URL_UPDATED" | "URL_DELETED" }>(req);
  switch (b.action) {
    case "sync": return syncProperty(id, { full: b.full });
    case "inspect": return inspect(id, b.urls ?? []);
    case "submit_sitemap": return submitSitemap(id, b.feed!);
    case "internal_links": return internalLinkSuggestions(id, ws, { sitemapUrls: b.sitemapUrls ?? [], from: b.from ?? daysAgoIso(90), to: b.to ?? daysAgoIso(2) });
    case "index": { const p = getProperty(id)!; return submitIndexing(p.service_account_id, b.urls ?? [], b.type ?? "URL_UPDATED", ws); }
  }
  throw new Error("Unknown action");
});
