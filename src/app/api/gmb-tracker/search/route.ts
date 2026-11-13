import { handler, body, num } from "@/lib/api";
import { searchBusiness, parseMapsUrl } from "@/lib/tools/gmb-tracker";
export const POST = handler(async (req) => {
  const b = await body<{ q: string; location_code: number; language_code: string; lat?: number; lng?: number }>(req);
  if (/google\.[a-z.]+\/maps|maps\.app\.goo\.gl/.test(b.q)) { const p = parseMapsUrl(b.q); return [{ title: p.name || "Business from URL", address: "", place_id: null, cid: p.cid, lat: p.lat, lng: p.lng, source: "url" }]; }
  return searchBusiness(b.q, { location_code: num(b.location_code, 2840), language_code: b.language_code || "en", lat: b.lat, lng: b.lng });
});
