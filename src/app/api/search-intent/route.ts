import { handler, body } from "@/lib/api";
import { startSearchIntent } from "@/lib/tools/bulk-metrics";
import { parseLines } from "@/lib/util";

export const POST = handler(async (req, { ws }) => {
  const b = await body<{ name?: string; keywords: string; language_code: string }>(req);
  const keywords = parseLines(b.keywords ?? "");
  if (!keywords.length) throw new Error("Paste at least one keyword");
  return { id: startSearchIntent(ws, { name: b.name, keywords, language_code: b.language_code || "en" }) };
});
