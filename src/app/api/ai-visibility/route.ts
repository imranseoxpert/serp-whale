import { handler, body, num } from "@/lib/api";
import { startAiVisibility, suggestCompetitors, brandFromWebsite, type AvConfig } from "@/lib/tools/ai-visibility";
export const POST = handler(async (req, { ws }) => {
  const b = await body<AvConfig & { action?: string; website?: string }>(req);
  if (b.action === "suggest") { const name = b.website ? await brandFromWebsite(b.website) : ""; const comps = b.website ? await suggestCompetitors(b.website, { location_code: num(b.location_code, 2840), language_code: b.language_code || "en" }) : { domains: [], cost: 0 }; return { brand: name, competitors: comps.domains, cost: comps.cost }; }
  if (!b.brand?.name) throw new Error("Brand name required");
  return { id: startAiVisibility(ws, { ...b, competitors: (b.competitors ?? []).slice(0, 5), location_code: b.location_code ? num(b.location_code) : null, language_code: b.language_code || "en", window_days: num(b.window_days, 90), platforms: b.platforms?.length ? b.platforms : ["google", "chat_gpt"], exclude_branded: b.exclude_branded ?? true, limit: num(b.limit, 200) }) };
});
