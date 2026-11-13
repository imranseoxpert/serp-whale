import { handler, body, num } from "@/lib/api";
import { startBulkMetrics } from "@/lib/tools/bulk-metrics";
import { parseLines } from "@/lib/util";
import type { MetricsSource } from "@/lib/keyword-metrics";

export const POST = handler(async (req, { ws }) => {
  const b = await body<{ name?: string; keywords: string; source: MetricsSource; location_code: number; location_name: string; language_code: string; intent?: boolean }>(req);
  const keywords = parseLines(b.keywords ?? "");
  if (!keywords.length) throw new Error("Paste at least one keyword");
  return { id: startBulkMetrics(ws, { name: b.name, keywords, source: b.source ?? "labs", location_code: num(b.location_code, 2840), location_name: b.location_name ?? "", language_code: b.language_code || "en", intent: !!b.intent }) };
});
