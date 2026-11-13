import { handler } from "@/lib/api";
import { ensureLocations, searchLocations } from "@/lib/dataforseo";
import { getDb } from "@/lib/db";

export const GET = handler(async (req) => {
  const u = new URL(req.url);
  const engine = u.searchParams.get("engine") ?? "google";
  await ensureLocations(engine);
  const q = u.searchParams.get("q") ?? "";
  if (u.searchParams.get("countries")) {
    return getDb().prepare("SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine=? AND location_type='Country' AND location_name LIKE ? ORDER BY location_name LIMIT 50").all(engine, `%${q}%`);
  }
  return searchLocations(q, engine);
});
