import { getSetting } from "./settings";

export type AiProvider = "openai" | "anthropic" | "openrouter" | "gemini" | "ollama";

export function resolveModel(model?: string): { provider: AiProvider; model: string } {
  const m = (model || getSetting("ai_model", "openai:gpt-4.1-mini")).trim();
  const [p, ...rest] = m.includes(":") ? m.split(":") : ["openai", m];
  return { provider: p as AiProvider, model: rest.join(":") };
}

export function aiConfigured(): boolean {
  return Boolean(getSetting("openai_key") || getSetting("anthropic_key") || getSetting("openrouter_key") || getSetting("gemini_key") || getSetting("ollama_url"));
}

export async function aiComplete(opts: { system?: string; prompt: string; model?: string; json?: boolean; maxTokens?: number; temperature?: number }): Promise<string> {
  const { provider, model } = resolveModel(opts.model);
  const maxTokens = opts.maxTokens ?? 4000;
  const temperature = opts.temperature ?? 0.4;
  if (provider === "anthropic") {
    const key = getSetting("anthropic_key");
    if (!key) throw new Error("Anthropic API key missing (Settings → AI)");
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system: opts.system, messages: [{ role: "user", content: opts.prompt + (opts.json ? "\n\nRespond with valid JSON only." : "") }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message ?? r.statusText);
    return (j.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  }
  if (provider === "gemini") {
    const key = getSetting("gemini_key");
    if (!key) throw new Error("Gemini API key missing (Settings → AI)");
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ systemInstruction: opts.system ? { parts: [{ text: opts.system }] } : undefined, contents: [{ parts: [{ text: opts.prompt }] }], generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: opts.json ? "application/json" : undefined } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message ?? r.statusText);
    return j.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
  }
  // OpenAI-compatible: openai, openrouter, ollama
  let url = "https://api.openai.com/v1/chat/completions";
  let key = getSetting("openai_key");
  if (provider === "openrouter") { url = "https://openrouter.ai/api/v1/chat/completions"; key = getSetting("openrouter_key"); }
  if (provider === "ollama") { url = getSetting("ollama_url", "http://localhost:11434").replace(/\/$/, "") + "/v1/chat/completions"; key = "ollama"; }
  if (!key) throw new Error(`${provider} API key missing (Settings → AI)`);
  const messages: { role: string; content: string }[] = [];
  if (opts.system) messages.push({ role: "system", content: opts.system });
  messages.push({ role: "user", content: opts.prompt });
  const body: Record<string, unknown> = { model, messages, temperature, max_tokens: maxTokens };
  if (opts.json && provider !== "ollama") body.response_format = { type: "json_object" };
  const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message ?? r.statusText);
  return j.choices?.[0]?.message?.content ?? "";
}

export function parseJsonLoose<T>(s: string): T {
  const m = s.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  return JSON.parse(m ? m[0] : s) as T;
}

/** Embeddings via OpenAI (default) or Ollama. Model format "openai:text-embedding-3-small" or "ollama:nomic-embed-text". */
export async function embed(texts: string[], model?: string): Promise<{ vectors: number[][]; model: string }> {
  const m = (model || getSetting("embedding_model", "openai:text-embedding-3-small")).trim();
  const [provider, name] = m.includes(":") ? m.split(":") : ["openai", m];
  const out: number[][] = [];
  const batches: string[][] = [];
  for (let i = 0; i < texts.length; i += 100) batches.push(texts.slice(i, i + 100));
  for (const batch of batches) {
    if (provider === "ollama") {
      const url = getSetting("ollama_url", "http://localhost:11434").replace(/\/$/, "") + "/api/embed";
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name, input: batch }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      out.push(...(j.embeddings as number[][]));
    } else {
      const key = provider === "openrouter" ? getSetting("openrouter_key") : getSetting("openai_key");
      if (!key) throw new Error("OpenAI API key missing (Settings → AI). Embeddings need OpenAI or Ollama.");
      const url = provider === "openrouter" ? "https://openrouter.ai/api/v1/embeddings" : "https://api.openai.com/v1/embeddings";
      const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model: name, input: batch }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? r.statusText);
      out.push(...(j.data as { embedding: number[] }[]).map((d) => d.embedding));
    }
  }
  return { vectors: out, model: m };
}

export function cosine(a: number[], b: number[]) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}
