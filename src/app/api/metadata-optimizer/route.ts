import { handler, body } from "@/lib/api";
import { startMetadataOptimizer, type MetaConfig } from "@/lib/tools/content";
export const POST = handler(async (req, { ws }) => { const b = await body<MetaConfig>(req); if (!b.urls?.length) throw new Error("Add at least one URL"); return { id: startMetadataOptimizer(ws, b) }; });
