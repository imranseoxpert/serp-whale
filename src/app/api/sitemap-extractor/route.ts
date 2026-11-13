import { handler, body } from "@/lib/api";
import { extractSitemap } from "@/lib/tools/content";
export const POST = handler(async (req) => { const b = await body<{ url: string; followIndex?: boolean; maxUrls?: number }>(req); if (!b.url) throw new Error("Sitemap URL required"); return extractSitemap(b.url.startsWith("http") ? b.url : "https://" + b.url, { followIndex: b.followIndex, maxUrls: b.maxUrls }); });
