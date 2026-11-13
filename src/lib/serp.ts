import * as cheerio from "cheerio";
import { dfsOne } from "./dataforseo";
import { domainOf, sleep } from "./util";
import { getSetting } from "./settings";

export type SerpItem = { type: string; position: number; rank_group: number; url: string | null; domain: string | null; title: string | null; description?: string | null; breadcrumb?: string | null; pixels_top?: number | null; extra?: Record<string, unknown> };
export type Serp = { keyword: string; check_url?: string; datetime?: string; se_results_count?: number; items: SerpItem[]; features: string[]; organic: SerpItem[]; paa: { question: string; url?: string | null; domain?: string | null; title?: string | null }[]; local_pack: { position: number; title: string; domain?: string | null; rating?: number | null }[]; ads: { position: number; title: string; url: string; domain: string; description?: string; block: string }[]; ai_overview?: { markdown: string; references: { url: string; domain: string; title?: string }[] } | null; cost: number; raw?: unknown };

export type SerpOptions = { location_code?: number; location_name?: string; location_coordinate?: string; language_code?: string; device?: "desktop" | "mobile"; depth?: number; paa_depth?: number; calculate_rectangles?: boolean; se_domain?: string; priority?: 1 | 2; tool?: string; cacheSec?: number; method?: "dfs" | "own_ip" | "proxies"; engine?: "google" | "bing"; load_async_ai_overview?: boolean; delaySec?: number };

const isGoto = (u: unknown) => typeof u === "string" && /^https?:\/\/(www\.)?google\.[a-z.]+\/(goto|url|aclk)\?/i.test(u);

/** DataForSEO sometimes returns Google redirect links (google.com/goto?url=…); recover the real domain from the breadcrumb or site name. */
function guessDomain(it: Record<string, unknown>): string | null {
  const url = it.url as string | undefined;
  const dom = it.domain as string | undefined;
  if (url && !isGoto(url)) return dom ?? domainOf(url);
  const bc = String(it.breadcrumb ?? "");
  const m = bc.match(/^(https?:\/\/[^\s›]+)/);
  if (m) return domainOf(m[1]);
  const site = String(it.website_name ?? "").split(/\s*·\s*|\u00a0/)[0].trim().toLowerCase();
  const known: Record<string, string> = { youtube: "youtube.com", instagram: "instagram.com", facebook: "facebook.com", tiktok: "tiktok.com", reddit: "reddit.com", pinterest: "pinterest.com", linkedin: "linkedin.com", "x (formerly twitter)": "x.com", quora: "quora.com", amazon: "amazon.com", wikipedia: "wikipedia.org" };
  if (known[site]) return known[site];
  return dom && !/^(www\.)?google\./.test(dom) ? dom : null;
}

function cleanUrl(u: string) {
  try { const x = new URL(u); x.searchParams.delete("srsltid"); return x.toString(); } catch { return u; }
}

/** Follow google.com/goto redirect links (two hops) to get real result URLs. Mutates the SERP in place. */
export async function resolveGoogleUrls(serp: Serp): Promise<Serp> {
  const targets = [...serp.items, ...serp.ads].filter((i) => isGoto(i.url));
  if (!targets.length) return serp;
  const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
  const hop = async (u: string) => { const r = await fetch(u, { redirect: "manual", headers: { "user-agent": ua }, signal: AbortSignal.timeout(8000) }); return r.headers.get("location"); };
  await Promise.all(targets.map(async (it) => {
    try {
      let u: string | null = it.url!;
      for (let i = 0; i < 3 && u && isGoto(u); i++) u = await hop(u.startsWith("http") ? u : "https://www.google.com" + u);
      if (u && !isGoto(u) && /^https?:\/\//.test(u)) { it.url = cleanUrl(u); it.domain = domainOf(u); }
    } catch { /* keep breadcrumb-derived domain */ }
  }));
  // organic/items share objects; ads are separate objects
  return serp;
}

/** Normalize a DataForSEO organic SERP result into a compact shape. */
export function normalizeSerp(result: Record<string, unknown>, cost = 0): Serp {
  const items = (result.items as Record<string, unknown>[]) ?? [];
  const out: Serp = { keyword: String(result.keyword ?? ""), check_url: result.check_url as string, datetime: result.datetime as string, se_results_count: result.se_results_count as number, items: [], features: Array.from(new Set((result.item_types as string[]) ?? [])), organic: [], paa: [], local_pack: [], ads: [], ai_overview: null, cost };
  for (const it of items) {
    const type = String(it.type);
    const rect = it.rectangle as { y?: number } | null | undefined;
    const base: SerpItem = { type, position: Number(it.rank_absolute ?? 0), rank_group: Number(it.rank_group ?? 0), url: (it.url as string) ?? null, domain: guessDomain(it), title: (it.title as string) ?? null, description: (it.description as string) ?? null, breadcrumb: (it.breadcrumb as string) ?? null, pixels_top: rect?.y ?? null };
    out.items.push(base);
    if (type === "organic" || type === "featured_snippet") out.organic.push(base);
    if (type === "people_also_ask") {
      for (const q of (it.items as Record<string, unknown>[]) ?? []) {
        const exp = (q.expanded_element as Record<string, unknown>[]) ?? [];
        const e = exp[0] ?? {};
        const refs = ((e.references as Record<string, unknown>[]) ?? ((e.items as Record<string, unknown>[]) ?? []).flatMap((x) => (x.references as Record<string, unknown>[]) ?? []));
        const ref = refs.find((r) => r.url) ?? {};
        const url = (e.url as string) ?? (ref.url as string) ?? null;
        out.paa.push({ question: String(q.title ?? ""), url, domain: (e.domain as string) ?? (ref.domain as string) ?? (url ? domainOf(url) : null), title: (e.title as string) ?? (ref.title as string) ?? (ref.source as string) ?? null });
      }
    }
    if (type === "local_pack") {
      out.local_pack.push({ position: Number(it.rank_group ?? 0), title: String(it.title ?? ""), domain: (it.domain as string) ?? null, rating: (it.rating as { value?: number } | null)?.value ?? null });
    }
    if (type === "map") {
      for (const m of ((it.items as Record<string, unknown>[]) ?? [])) out.local_pack.push({ position: Number(m.rank_group ?? 0), title: String(m.title ?? ""), domain: (m.domain as string) ?? null, rating: (m.rating as { value?: number } | null)?.value ?? null });
    }
    if (type === "paid") {
      out.ads.push({ position: Number(it.rank_group ?? 0), title: String(it.title ?? ""), url: String(it.url ?? ""), domain: guessDomain(it) ?? "", description: (it.description as string) ?? "", block: out.organic.length === 0 ? "top" : "bottom" });
    }
    if (type === "ai_overview") {
      const refs: { url: string; domain: string; title?: string }[] = [];
      const collect = (arr: Record<string, unknown>[] | null | undefined) => { for (const r of arr ?? []) if (r.url) refs.push({ url: String(r.url), domain: String(r.domain ?? domainOf(String(r.url))), title: (r.title as string) ?? undefined }); };
      collect(it.references as Record<string, unknown>[]);
      for (const sub of ((it.items as Record<string, unknown>[]) ?? [])) collect(sub.references as Record<string, unknown>[]);
      out.ai_overview = { markdown: String(it.markdown ?? it.text ?? ""), references: refs };
    }
  }
  return out;
}

/** Fetch a SERP live (DataForSEO) or via own IP / proxies (best-effort HTML scrape). */
export async function fetchSerp(keyword: string, o: SerpOptions = {}): Promise<Serp> {
  const method = o.method ?? "dfs";
  if (method === "dfs") {
    const engine = o.engine ?? "google";
    const task: Record<string, unknown> = { keyword, language_code: o.language_code ?? "en", device: o.device ?? "desktop", depth: Math.min(o.depth ?? 100, 700) };
    if (o.location_coordinate) task.location_coordinate = o.location_coordinate;
    else if (o.location_name && !o.location_code) task.location_name = o.location_name;
    else task.location_code = o.location_code ?? 2840;
    if (o.se_domain) task.se_domain = o.se_domain;
    if (o.paa_depth) task.people_also_ask_click_depth = Math.min(4, o.paa_depth);
    if (o.calculate_rectangles) task.calculate_rectangles = true;
    if (o.load_async_ai_overview) task.load_async_ai_overview = true;
    const { result, cost } = await dfsOne(`/v3/serp/${engine}/organic/live/advanced`, task, { tool: o.tool ?? "serp", cacheSec: o.cacheSec });
    if (!result) return { keyword, items: [], features: [], organic: [], paa: [], local_pack: [], ads: [], cost, ai_overview: null };
    return resolveGoogleUrls(normalizeSerp(result, cost));
  }
  return scrapeGoogleHtml(keyword, o);
}

/** Build Google's UULE parameter for a canonical location name. */
export function uuleFor(canonicalName: string): string {
  const b = Buffer.from(canonicalName, "utf8");
  const key = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lenChar = key[b.length] ?? "A";
  return "w+CAIQICI" + lenChar + b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function googleSearchUrl(keyword: string, o: { canonicalName?: string; hl?: string; gl?: string; num?: number; device?: string; domain?: string }) {
  const u = new URL(`https://www.${o.domain ?? "google.com"}/search`);
  u.searchParams.set("q", keyword);
  if (o.hl) u.searchParams.set("hl", o.hl);
  if (o.gl) u.searchParams.set("gl", o.gl);
  if (o.num) u.searchParams.set("num", String(o.num));
  if (o.canonicalName) u.searchParams.set("uule", uuleFor(o.canonicalName));
  u.searchParams.set("pws", "0");
  return u.toString();
}

function pickProxy(): string | null {
  const list = getSetting("proxies", "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!list.length) return null;
  return list[Math.floor(Math.random() * list.length)];
}

/** Best-effort Google HTML scrape (own IP / proxies). Google changes markup often; DataForSEO is the reliable path. */
export async function scrapeGoogleHtml(keyword: string, o: SerpOptions): Promise<Serp> {
  const url = googleSearchUrl(keyword, { canonicalName: o.location_name, hl: o.language_code ?? "en", num: Math.min(o.depth ?? 100, 100) });
  const ua = o.device === "mobile" ? "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36" : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
  const proxy = o.method === "proxies" ? pickProxy() : null;
  if (o.method === "own_ip") await sleep(Math.max(3, o.delaySec ?? 3) * 1000);
  const headers: Record<string, string> = { "user-agent": ua, "accept-language": `${o.language_code ?? "en"},en;q=0.8` };
  let html = "";
  if (proxy) {
    // Proxies are expected as http://user:pass@host:port — use undici ProxyAgent when available.
    const { ProxyAgent, fetch: ufetch } = await import("undici");
    const r = await ufetch(url, { headers, dispatcher: new ProxyAgent(proxy) });
    html = await r.text();
  } else {
    const r = await fetch(url, { headers });
    html = await r.text();
  }
  const $ = cheerio.load(html);
  const serp: Serp = { keyword, check_url: url, items: [], features: [], organic: [], paa: [], local_pack: [], ads: [], cost: 0, ai_overview: null };
  if (/detected unusual traffic|recaptcha/i.test(html)) throw new Error("Google served a CAPTCHA / bot-detection page. Use proxies or the DataForSEO SERP API.");
  let pos = 0;
  $("div.g, div[data-sokoban-container], div.MjjYud").each((_, el) => {
    const a = $(el).find("a[href^='http']").first();
    const href = a.attr("href");
    const title = $(el).find("h3").first().text().trim();
    if (!href || !title) return;
    if (serp.organic.some((x) => x.url === href)) return;
    pos++;
    const item: SerpItem = { type: "organic", position: pos, rank_group: pos, url: href, domain: domainOf(href), title, description: $(el).find("div[data-sncf], div.VwiC3b").first().text().trim() };
    serp.items.push(item);
    serp.organic.push(item);
  });
  $("div[jsname][data-q], div.related-question-pair").each((_, el) => {
    const q = $(el).attr("data-q") || $(el).text().trim();
    if (q) serp.paa.push({ question: q });
  });
  if (serp.paa.length) serp.features.push("people_also_ask");
  if ($("div[data-attrid='kc:/local:one line summary'], div.VkpGBb").length) serp.features.push("local_pack");
  if ($("#tads, #tadsb").length) serp.features.push("paid");
  serp.features.push("organic");
  return serp;
}
