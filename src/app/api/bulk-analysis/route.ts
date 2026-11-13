import { handler, body, num } from "@/lib/api";
import { startBulkAnalysis, type BulkConfig } from "@/lib/tools/bulk-analysis";
import { parseLines } from "@/lib/util";
export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<BulkConfig, "targets"> & { targets: string }>(req);
  const targets = parseLines(b.targets ?? "");
  if (!targets.length) throw new Error("Paste at least one domain or URL");
  if (targets.length > 1000) throw new Error("Maximum 1,000 targets per run");
  return { id: startBulkAnalysis(ws, { ...b, targets, location_code: num(b.location_code, 2840), language_code: b.language_code || "en" }) };
});
