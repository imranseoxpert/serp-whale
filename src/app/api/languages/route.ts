import { handler } from "@/lib/api";
import { ensureLocations, listLanguages } from "@/lib/dataforseo";

export const GET = handler(async (req) => {
  const engine = new URL(req.url).searchParams.get("engine") ?? "google";
  await ensureLocations(engine);
  return listLanguages(engine);
});
