import { handler, body, num } from "@/lib/api";
import { fetchSerp } from "@/lib/serp";
import { normUrl } from "@/lib/util";

export const POST = handler(async (req) => {
  const b = await body<{ a: string; b: string; location_code: number; language_code: string; device: "desktop" | "mobile"; method: "dfs" | "own_ip" | "proxies"; top: number }>(req);
  if (!b.a?.trim() || !b.b?.trim()) throw new Error("Two keywords required");
  const o = { location_code: num(b.location_code, 2840), language_code: b.language_code || "en", device: b.device ?? "desktop", depth: Math.max(10, num(b.top, 10)), method: b.method ?? "dfs", tool: "serp-similarity", cacheSec: 86400 } as const;
  const [sa, sb] = await Promise.all([fetchSerp(b.a.trim(), o), fetchSerp(b.b.trim(), o)]);
  const top = num(b.top, 10);
  const ua = sa.organic.slice(0, top), ub = sb.organic.slice(0, top);
  const setB = new Map(ub.map((x) => [normUrl(x.url), x.position]));
  const commonUrls = ua.filter((x) => x.url && setB.has(normUrl(x.url))).map((x) => ({ url: x.url, a: x.position, b: setB.get(normUrl(x.url))! }));
  const domA = new Set(ua.map((x) => x.domain)), domB = new Set(ub.map((x) => x.domain));
  const commonDomains = Array.from(domA).filter((d) => domB.has(d));
  const similarity = ua.length && ub.length ? commonUrls.length / Math.min(ua.length, ub.length) : 0;
  return { a: { keyword: b.a, items: ua, features: sa.features, check_url: sa.check_url }, b: { keyword: b.b, items: ub, features: sb.features, check_url: sb.check_url }, commonUrls, commonDomains, similarity, cost: sa.cost + sb.cost, verdict: commonUrls.length >= 4 ? "Same page can target both" : commonUrls.length >= 2 ? "Borderline — consider one page with sections" : "Separate pages recommended" };
});
