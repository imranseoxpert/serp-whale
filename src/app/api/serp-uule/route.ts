import { handler, body } from "@/lib/api";
import { googleSearchUrl, uuleFor } from "@/lib/serp";
import { getDb } from "@/lib/db";

export const POST = handler(async (req) => {
  const b = await body<{ keyword: string; location_code: number; location_name: string; language_code: string; device?: string }>(req);
  const loc = getDb().prepare("SELECT location_name, country_iso_code FROM locations WHERE location_code=? LIMIT 1").get(Number(b.location_code)) as { location_name: string; country_iso_code: string } | undefined;
  const canonical = loc?.location_name ?? b.location_name;
  const url = googleSearchUrl(b.keyword, { canonicalName: canonical, hl: b.language_code, gl: loc?.country_iso_code?.toLowerCase(), num: 20 });
  return { url, uule: uuleFor(canonical), canonical };
});
