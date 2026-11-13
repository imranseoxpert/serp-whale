import { handler, body, num } from "@/lib/api";
import { startPaa, type PaaConfig } from "@/lib/tools/paa";
import { parseLines } from "@/lib/util";

export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<PaaConfig, "keywords"> & { keywords: string }>(req);
  const keywords = parseLines(b.keywords ?? "");
  if (!keywords.length) throw new Error("Paste at least one keyword");
  return { id: startPaa(ws, { ...b, keywords, location_code: num(b.location_code, 2840), depth: Math.min(4, Math.max(1, num(b.depth, 2))), device: b.device ?? "desktop", method: b.method ?? "dfs" }) };
});
