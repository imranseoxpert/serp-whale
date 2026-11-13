import { handler, body } from "@/lib/api";
import { aiComplete } from "@/lib/ai";
export const POST = handler(async (req) => { const b = await body<{ context: string }>(req); const text = await aiComplete({ system: "You are a senior SEO analyst. Be specific, concise and practical. Use short paragraphs or bullets. Mention likely causes (algorithm updates, SERP feature changes, seasonality, cannibalization, content changes) and concrete next steps.", prompt: b.context.slice(0, 12000), maxTokens: 800 }); return { text }; });
