import { handler, body, num } from "@/lib/api";
import { startAds, type AdsConfig } from "@/lib/tools/ads-vision";
import { parseLines } from "@/lib/util";

export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<AdsConfig, "keywords"> & { keywords: string }>(req);
  const keywords = parseLines(b.keywords ?? "");
  if (!keywords.length) throw new Error("Paste at least one keyword");
  return { id: startAds(ws, { ...b, keywords, location_code: num(b.location_code, 2840), device: b.device ?? "desktop" }) };
});
