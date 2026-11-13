import { handler, body } from "@/lib/api";
import { llmOverview, updateLlm, deleteLlm, runLlm, rematch } from "@/lib/tools/llm-tracker";
export const GET = handler(async (_req, { params }) => llmOverview(Number(params.id)));
export const POST = handler(async (req, { params }) => { const b = await body<{ action?: string }>(req); if (b.action === "rematch") return { updated: rematch(Number(params.id)) }; return { snapshot: await runLlm(Number(params.id)) }; });
export const PATCH = handler(async (req, { params }) => { const b = await body(req); updateLlm(Number(params.id), b); if ("brands" in b || "competitors" in b) rematch(Number(params.id)); return { ok: true }; });
export const DELETE = handler(async (_req, { params }) => { deleteLlm(Number(params.id)); return { ok: true }; });
