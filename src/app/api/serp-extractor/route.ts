import { handler, body, num } from "@/lib/api";
import { startExtract, type ExtractConfig } from "@/lib/tools/serp-extractor";
import { parseLines } from "@/lib/util";

export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<ExtractConfig, "keywords"> & { keywords: string }>(req);
  const keywords = parseLines(b.keywords ?? "");
  if (!keywords.length) throw new Error("Paste at least one keyword");
  return { id: startExtract(ws, { ...b, keywords, location_code: num(b.location_code, 2840), depth: Math.min(100, Math.max(10, num(b.depth, 10))), device: b.device ?? "desktop", method: b.method ?? "dfs", priority: (num(b.priority, 1) as 1 | 2) }) };
});
