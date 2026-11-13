import { handler, body } from "@/lib/api";
import { startCheckMentions } from "@/lib/tools/content";
export const POST = handler(async (req, { ws }) => { const b = await body<{ name?: string; pairs: { url: string; keyword: string }[] }>(req); const pairs = (b.pairs ?? []).filter((p) => p.url && p.keyword); if (!pairs.length) throw new Error("Add URL + keyword pairs"); return { id: startCheckMentions(ws, { name: b.name, pairs }) }; });
