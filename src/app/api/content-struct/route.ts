import { handler, body, num } from "@/lib/api";
import { startContentStruct, type StructConfig } from "@/lib/tools/content";
import { parseLines } from "@/lib/util";
export const POST = handler(async (req, { ws }) => { const b = await body<Omit<StructConfig, "keywords" | "exclude"> & { keywords: string; exclude: string }>(req); const keywords = parseLines(b.keywords ?? ""); if (!keywords.length) throw new Error("Enter at least one keyword"); return { id: startContentStruct(ws, { ...b, keywords, exclude: parseLines(b.exclude ?? ""), location_code: num(b.location_code, 2840), top: Math.min(30, num(b.top, 20)), device: b.device ?? "desktop", method: b.method ?? "dfs" }) }; });
