import { createReport, runJob, upsertItem } from "../reports";
import { fetchSerp } from "../serp";
import { pMap } from "../util";

export type AdsConfig = { name?: string; keywords: string[]; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile" };

export function startAds(ws: number, c: AdsConfig) {
  const id = createReport(ws, "ads-vision", c.name || `${c.keywords.length} keywords · ads`, c, c.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0, ads = 0;
    await pMap(c.keywords, async (kw) => {
      if (ctx.cancelled()) return;
      try {
        const s = await fetchSerp(kw, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 20, tool: "ads-vision", cacheSec: 86400 });
        ctx.cost(s.cost);
        const shopping = s.items.filter((i) => i.type === "shopping").length;
        upsertItem(id, "row", kw, { keyword: kw, ads: s.ads, ads_count: s.ads.length, top: s.ads.filter((a) => a.block === "top").length, bottom: s.ads.filter((a) => a.block === "bottom").length, shopping, check_url: s.check_url, organic_top3: s.organic.slice(0, 3).map((o) => o.domain) });
        ads += s.ads.length;
      } catch (e) { ctx.log(`${kw}: ${(e as Error).message}`); }
      done++; ctx.progress(done);
    }, 8);
    return { ads };
  });
  return id;
}
