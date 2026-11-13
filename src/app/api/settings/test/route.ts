import { handler, body } from "@/lib/api";
import { getBalance } from "@/lib/dataforseo";
import { aiComplete } from "@/lib/ai";

export const POST = handler(async (req) => {
  const { what } = await body<{ what: string }>(req);
  if (what === "dfs") {
    const b = await getBalance();
    return { ok: true, message: b ? `Connected as ${b.login}. Balance: $${b.balance.toFixed(2)}` : "Credentials missing" };
  }
  if (what === "ai") {
    const out = await aiComplete({ prompt: "Reply with the single word OK.", maxTokens: 20 });
    return { ok: true, message: `AI replied: ${out.trim().slice(0, 50)}` };
  }
  return { ok: false, message: "unknown" };
});
