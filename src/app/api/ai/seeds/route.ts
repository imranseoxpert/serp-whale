import { handler, body } from "@/lib/api";
import { aiComplete, parseJsonLoose } from "@/lib/ai";

export const POST = handler(async (req) => {
  const b = await body<{ keyword: string; topic?: string; count?: number; template?: string }>(req);
  const n = Math.min(50, b.count ?? 20);
  const prompt = b.template
    ? `Give ${n} short values to fill the {slot} in this keyword template: "${b.template}". Return JSON {"values":[...]} only.`
    : `Give ${n} related seed keywords for "${b.keyword}"${b.topic ? ` in the context of ${b.topic}` : ""}. Short, 1–4 words each, no numbering. Return JSON {"seeds":[...]} only.`;
  const out = await aiComplete({ prompt, json: true, maxTokens: 1500 });
  const j = parseJsonLoose<{ seeds?: string[]; values?: string[] }>(out);
  return { seeds: (j.seeds ?? j.values ?? []).map((s) => String(s).trim()).filter(Boolean) };
});
