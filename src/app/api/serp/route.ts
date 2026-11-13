import { handler, body, num } from "@/lib/api";
import { fetchSerp } from "@/lib/serp";

/** Ad-hoc live SERP (used by "view SERP" buttons). */
export const POST = handler(async (req) => {
  const b = await body<{ keyword: string; location_code: number; language_code: string; device?: "desktop" | "mobile"; depth?: number; location_name?: string }>(req);
  return fetchSerp(b.keyword, { location_code: num(b.location_code, 2840), language_code: b.language_code || "en", device: b.device ?? "desktop", depth: num(b.depth, 20), tool: "serp-view", cacheSec: 3600 });
});
