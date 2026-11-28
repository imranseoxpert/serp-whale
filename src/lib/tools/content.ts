import { createReport, runJob, addItems, upsertItem, getItems, getReport, updateReport, addCost, appendLog } from "../reports";
import { fetchSerp } from "../serp";
import { fetchPage, parseHtml, type PageData } from "../scrape";
import { aiComplete, parseJsonLoose } from "../ai";
import { getSetting } from "../settings";
import { pMap, domainOf } from "../util";
import { getDb } from "../db";

/* ---------------- Content Struct ---------------- */
export type StructConfig = { name?: string; keywords: string[]; group?: string; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; exclude: string[]; method: "dfs" | "own_ip" | "proxies"; top: number };
export type Competitor = { position: number; url: string; domain: string; title: string | null; page: Omit<PageData, "html" | "links" | "images"> & { images?: number } };

export function startContentStruct(ws: number, c: StructConfig) {
  const id = createReport(ws, "content-struct", c.name || c.keywords[0] + (c.keywords.length > 1 ? ` +${c.keywords.length - 1}` : ""), c, c.keywords.length);
  runJob(id, async (ctx) => {
    let done = 0;
    for (const kw of c.keywords) {
      if (ctx.cancelled()) break;
      const serp = await fetchSerp(kw, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: Math.min(100, c.top + 10), method: c.method, tool: "content-struct", cacheSec: 86400 });
      ctx.cost(serp.cost);
      const ex = c.exclude.map(domainOf);
      const urls = serp.organic.filter((o) => o.url && !ex.some((e) => o.domain === e || o.domain?.endsWith("." + e))).slice(0, c.top);
      const comps = await pMap(urls, async (o) => { const p = await fetchPage(o.url!); const { html, links, images, ...rest } = p; void html; void links; return { position: o.position, url: o.url!, domain: o.domain!, title: o.title, page: { ...rest, images: images.length } } as Competitor; }, 5);
      upsertItem(id, "keyword", kw, { keyword: kw, group: c.group ?? "", features: serp.features, competitors: comps, paa: serp.paa.map((p) => p.question), outline: [], meta: {} });
      done++; ctx.progress(done); ctx.log(`${kw}: scraped ${comps.filter((x) => !x.page.error).length}/${comps.length} pages`);
    }
    return { keywords: done };
  });
  return id;
}

export function manualHtml(id: number, keyword: string, url: string, html: string) {
  const item = getItems<{ keyword: string; competitors: Competitor[] }>(id, "keyword").find((k) => k.keyword === keyword);
  if (!item) throw new Error("Keyword not found");
  const p = parseHtml(url, html); const { html: _h, links, images, ...rest } = p; void _h; void links;
  const comps = item.competitors.map((c) => (c.url === url ? { ...c, page: { ...rest, images: images.length, error: undefined } } : c));
  const { _id, _key, ...data } = item; void _id;
  upsertItem(id, "keyword", _key!, { ...data, competitors: comps });
  return { ok: true };
}

export function saveOutline(id: number, keyword: string, outline: unknown[], meta: Record<string, unknown>) {
  const item = getItems<Record<string, unknown>>(id, "keyword").find((k) => k.keyword === keyword);
  if (!item) throw new Error("Keyword not found");
  const { _id, _key, ...data } = item; void _id;
  upsertItem(id, "keyword", _key!, { ...data, outline, meta });
  return { ok: true };
}

export async function generateOutline(id: number, keyword: string, o: { model?: string; instructions?: string }) {
  const item = getItems<{ keyword: string; competitors: Competitor[]; paa: string[] }>(id, "keyword").find((k) => k.keyword === keyword);
  if (!item) throw new Error("Keyword not found");
  const comp = item.competitors.filter((c) => !c.page.error).map((c) => `URL: ${c.url}\nTitle: ${c.page.title}\nMeta: ${c.page.description}\nHeadings:\n${c.page.headings.map((h) => `${"  ".repeat(h.level - 1)}H${h.level} ${h.text}`).join("\n")}`).join("\n\n");
  const prompt = `You are an SEO content strategist. Target keyword: "${keyword}".\n\nTop-ranking competitor structures:\n${comp.slice(0, 60000)}\n\nPeople Also Ask: ${item.paa.join(" | ")}\n\n${o.instructions ?? "Create a comprehensive, non-duplicative hierarchical outline that covers everything competitors cover plus gaps they miss."}\n\nReturn JSON: {"meta_title": "...", "meta_description": "...", "outline": [{"level": 1, "text": "..."}, {"level": 2, "text": "..."}]} with 15–40 headings.`;
  const out = await aiComplete({ prompt, model: o.model, json: true, maxTokens: 4000 });
  const jr = parseJsonLoose<{ meta_title?: string; meta_description?: string; outline?: { level: number; text: string }[] }>(out);
  saveOutline(id, keyword, jr.outline ?? [], { meta_title: jr.meta_title, meta_description: jr.meta_description });
  return jr;
}

/* ---------------- Bulk Check Mentions ---------------- */
export type MentionsConfig = { name?: string; pairs: { url: string; keyword: string }[] };
export function startCheckMentions(ws: number, c: MentionsConfig) {
  const id = createReport(ws, "check-mentions", c.name || `${c.pairs.length} URL/keyword checks`, c, c.pairs.length);
  runJob(id, async (ctx) => {
    const cache = new Map<string, PageData>();
    let done = 0;
    await pMap(c.pairs, async (p) => {
      if (ctx.cancelled()) return;
      const page = cache.get(p.url) ?? (await fetchPage(p.url));
      cache.set(p.url, page);
      const kw = p.keyword.toLowerCase();
      const has = (s: string | undefined) => (s ?? "").toLowerCase().includes(kw);
      const count = (s: string) => (s.toLowerCase().match(new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length;
      upsertItem(id, "row", `${p.url}::${p.keyword}`, { url: p.url, keyword: p.keyword, status: page.status, error: page.error ?? null, title: has(page.title), title_text: page.title, description: has(page.description), h1: page.h1.some(has), h1_text: page.h1.join(" | "), h2: page.headings.filter((h) => h.level === 2).some((h) => has(h.text)), h3plus: page.headings.filter((h) => h.level >= 3).some((h) => has(h.text)), body: has(page.text), body_count: count(page.text), alt: page.images.some((i) => has(i.alt)), url_slug: has(decodeURIComponent(p.url)), word_count: page.wordCount, density: page.wordCount ? Number(((count(page.text) * kw.split(/\s+/).length) / page.wordCount * 100).toFixed(2)) : 0 });
      done++; ctx.progress(done);
    }, 5);
    return { checked: done };
  });
  return id;
}

/* ---------------- Metadata Optimizer ---------------- */
export type MetaConfig = { name?: string; urls: string[]; keywords?: Record<string, string>; model?: string; instructions?: string; brand?: string; workers?: number };
export function startMetadataOptimizer(ws: number, c: MetaConfig) {
  const id = createReport(ws, "metadata-optimizer", c.name || `${c.urls.length} pages · metadata`, c, c.urls.length);
  runJob(id, async (ctx) => {
    let done = 0;
    await pMap(c.urls, async (url) => {
      if (ctx.cancelled()) return;
      const page = await fetchPage(url);
      const row: Record<string, unknown> = { url, status: page.status, error: page.error ?? null, keyword: c.keywords?.[url] ?? "", current: { title: page.title, description: page.description, h1: page.h1[0] ?? "" }, lengths: { title: page.title.length, description: page.description.length } };
      if (!page.error) {
        try {
          const prompt = `Rewrite SEO metadata for this page.\nURL: ${url}\nTarget keyword: ${c.keywords?.[url] ?? "(infer from content)"}\nBrand: ${c.brand ?? getSetting("brand_name", "")}\nCurrent title: ${page.title}\nCurrent description: ${page.description}\nCurrent H1: ${page.h1[0] ?? ""}\nHeadings: ${page.headings.slice(0, 15).map((h) => h.text).join(" | ")}\nContent excerpt: ${page.text.slice(0, 2500)}\n\n${c.instructions ?? "Title 50–60 characters with the keyword near the front; meta description 140–155 characters with a clear benefit and call to action; H1 that matches intent and differs from the title. Natural language, no clickbait, no quotes."}\nReturn JSON {"title":"...","description":"...","h1":"...","rationale":"..."}.`;
          const out = await aiComplete({ prompt, model: c.model, json: true, maxTokens: 600 });
          row.proposed = parseJsonLoose(out);
        } catch (e) { row.error = (e as Error).message; }
      }
      upsertItem(id, "row", url, row);
      done++; ctx.progress(done);
    }, Math.max(1, Math.min(8, c.workers ?? 3)));
    return { pages: done };
  });
  return id;
}

/** Apply title/description (via Yoast/RankMath meta or core) and H1 to WordPress through the REST API. */
export async function applyToWordPress(url: string, meta: { title?: string; description?: string; h1?: string }) {
  const site = getSetting("wp_url").replace(/\/$/, ""), user = getSetting("wp_user"), pass = getSetting("wp_app_password");
  if (!site || !user || !pass) throw new Error("WordPress integration not configured (Settings → WordPress)");
  const auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  const slug = new URL(url).pathname.replace(/\/$/, "").split("/").pop();
  const find = async (type: string) => { const r = await fetch(`${site}/wp-json/wp/v2/${type}?slug=${encodeURIComponent(slug ?? "")}&_fields=id,title,link`, { headers: { Authorization: auth } }); return r.ok ? ((await r.json()) as { id: number; link: string }[]).find((p) => p.link.replace(/\/$/, "") === url.replace(/\/$/, "")) : undefined; };
  const post = (await find("posts")) ?? (await find("pages"));
  if (!post) throw new Error(`No WordPress post/page found for ${url}`);
  const type = (await find("posts")) ? "posts" : "pages";
  const body: Record<string, unknown> = { meta: {} };
  if (meta.h1) body.title = meta.h1;
  if (meta.title) { (body.meta as Record<string, unknown>)._yoast_wpseo_title = meta.title; (body.meta as Record<string, unknown>).rank_math_title = meta.title; }
  if (meta.description) { (body.meta as Record<string, unknown>)._yoast_wpseo_metadesc = meta.description; (body.meta as Record<string, unknown>).rank_math_description = meta.description; }
  const r = await fetch(`${site}/wp-json/wp/v2/${type}/${post.id}`, { method: "POST", headers: { Authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`WordPress returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { ok: true, id: post.id };
}

/* ---------------- NLP Text Analysis ---------------- */
export type NlpResult = { provider: string; entities: { name: string; type: string; salience: number; count: number; wikipedia?: string }[]; topics: { label: string; score: number }[]; sentiment?: { score: number; magnitude: number } | null; language?: string; sentences?: { text: string; entities: string[] }[] };

export async function analyzeText(text: string, o: { provider?: "google" | "textrazor" | "dandelion" | "builtin"; language?: string }): Promise<NlpResult> {
  const provider = o.provider ?? (getSetting("google_nlp_key") ? "google" : getSetting("textrazor_key") ? "textrazor" : getSetting("dandelion_key") ? "dandelion" : "builtin");
  text = text.slice(0, 100000);
  if (provider === "google") {
    const key = getSetting("google_nlp_key"); if (!key) throw new Error("Google NLP key missing");
    const r = await fetch(`https://language.googleapis.com/v1/documents:annotateText?key=${key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: { type: "PLAIN_TEXT", content: text, language: o.language }, features: { extractEntities: true, extractDocumentSentiment: true, classifyText: text.split(/\s+/).length > 20 }, encodingType: "UTF8" }) });
    const jr = await r.json(); if (!r.ok) throw new Error(jr.error?.message ?? "Google NLP error");
    return { provider, entities: ((jr.entities ?? []) as Record<string, unknown>[]).map((e) => ({ name: String(e.name), type: String(e.type), salience: Number(e.salience ?? 0), count: ((e.mentions as unknown[]) ?? []).length, wikipedia: (e.metadata as Record<string, string>)?.wikipedia_url })), topics: ((jr.categories ?? []) as { name: string; confidence: number }[]).map((c) => ({ label: c.name, score: c.confidence })), sentiment: jr.documentSentiment ?? null, language: jr.language };
  }
  if (provider === "textrazor") {
    const key = getSetting("textrazor_key"); if (!key) throw new Error("TextRazor key missing");
    const r = await fetch("https://api.textrazor.com/", { method: "POST", headers: { "x-textrazor-key": key, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ text, extractors: "entities,topics", ...(o.language ? { languageOverride: o.language } : {}) }) });
    const jr = await r.json(); if (!r.ok || jr.error) throw new Error(jr.error ?? "TextRazor error");
    const ents = new Map<string, { name: string; type: string; salience: number; count: number; wikipedia?: string }>();
    for (const e of (jr.response?.entities ?? []) as Record<string, unknown>[]) { const k = String(e.entityId ?? e.matchedText); const x = ents.get(k) ?? { name: k, type: ((e.type as string[]) ?? [])[0] ?? "Thing", salience: 0, count: 0, wikipedia: e.wikiLink as string }; x.count++; x.salience = Math.max(x.salience, Number(e.relevanceScore ?? 0)); ents.set(k, x); }
    return { provider, entities: Array.from(ents.values()).sort((a, b) => b.salience - a.salience), topics: ((jr.response?.topics ?? []) as { label: string; score: number }[]).slice(0, 30).map((t) => ({ label: t.label, score: t.score })), language: jr.response?.language };
  }
  if (provider === "dandelion") {
    const token = getSetting("dandelion_key"); if (!token) throw new Error("Dandelion token missing");
    const r = await fetch("https://api.dandelion.eu/datatxt/nex/v1/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, text: text.slice(0, 30000), include: "types,categories", ...(o.language ? { lang: o.language } : {}) }) });
    const jr = await r.json(); if (!r.ok) throw new Error(jr.message ?? "Dandelion error");
    const ents = new Map<string, { name: string; type: string; salience: number; count: number; wikipedia?: string }>();
    for (const a of (jr.annotations ?? []) as Record<string, unknown>[]) { const k = String(a.title ?? a.spot); const x = ents.get(k) ?? { name: k, type: String(((a.types as string[]) ?? ["Thing"])[0]).split("/").pop() ?? "Thing", salience: 0, count: 0, wikipedia: a.uri as string }; x.count++; x.salience = Math.max(x.salience, Number(a.confidence ?? 0)); ents.set(k, x); }
    const topics = new Map<string, number>(); for (const a of (jr.annotations ?? []) as { categories?: string[] }[]) for (const c of a.categories ?? []) topics.set(c, (topics.get(c) ?? 0) + 1);
    return { provider, entities: Array.from(ents.values()).sort((a, b) => b.salience - a.salience), topics: Array.from(topics).map(([label, n]) => ({ label, score: n })).sort((a, b) => b.score - a.score).slice(0, 30), language: jr.lang };
  }
  // built-in: capitalized phrase & n-gram frequency heuristic
  const words = text.split(/\s+/);
  const stop = new Set("the a an and or of to in on for with by from at as is are was were be been it its this that these those we you they he she i our your their his her not no yes but if then than so such can will would should could may might do does did have has had about into over under more most less least very also just only new one two three first last".split(" "));
  const caps = new Map<string, number>();
  for (const m of text.matchAll(/\b([A-Z][\w'&-]+(?:[ \t]+[A-Z][\w'&-]+){0,3})\b/g)) { const parts = m[1].split(/\s+/); while (parts.length && stop.has(parts[0].toLowerCase())) parts.shift(); while (parts.length && stop.has(parts[parts.length - 1].toLowerCase())) parts.pop(); const k = parts.join(" "); if (!k || k.length < 2) continue; caps.set(k, (caps.get(k) ?? 0) + 1); }
  const grams = new Map<string, number>();
  const lw = words.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, "")).filter(Boolean);
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= lw.length; i++) { const g = lw.slice(i, i + n); if (stop.has(g[0]) || stop.has(g[n - 1])) continue; const k = g.join(" "); grams.set(k, (grams.get(k) ?? 0) + 1); }
  const total = Math.max(1, lw.length);
  return { provider: "builtin", entities: Array.from(caps).filter(([, c]) => c >= (total < 400 ? 1 : 2)).map(([name, count]) => ({ name, type: "PROPER_NOUN", salience: Number((count / total * 10).toFixed(4)), count })).sort((a, b) => b.count - a.count).slice(0, 60), topics: Array.from(grams).filter(([k, c]) => c >= 3 && k.length > 3).map(([label, c]) => ({ label, score: Number((c / total * (label.split(" ").length)).toFixed(4)) })).sort((a, b) => b.score - a.score).slice(0, 40), sentiment: null };
}

export async function textFromInput(input: { text?: string; html?: string; url?: string }) {
  if (input.url) { const p = await fetchPage(input.url); if (p.error) throw new Error(p.error); return { text: `${p.title}. ${p.description}. ${p.text}`, title: p.title }; }
  if (input.html) { const p = parseHtml("https://example.com/", input.html); return { text: `${p.title}. ${p.text}`, title: p.title }; }
  return { text: input.text ?? "", title: "" };
}

/* ---------------- Sitemap Extractor ---------------- */
export async function extractSitemap(url: string, o: { maxUrls?: number; followIndex?: boolean } = {}): Promise<{ urls: { loc: string; lastmod?: string; source: string }[]; sitemaps: string[]; type: string; errors: string[] }> {
  const { XMLParser } = await import("fast-xml-parser");
  const parser = new XMLParser({ ignoreAttributes: false });
  const out: { loc: string; lastmod?: string; source: string }[] = []; const sitemaps: string[] = []; const errors: string[] = []; const seen = new Set<string>();
  const max = o.maxUrls ?? 200000;
  const headers = { "user-agent": "Mozilla/5.0 (compatible; SERPWhale/1.0; +https://localhost)", accept: "application/xml,text/xml,text/html,*/*" };
  const fetchBody = async (u: string) => { const r = await fetch(u, { headers, signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); if (u.endsWith(".gz") || r.headers.get("content-type")?.includes("gzip")) { const { gunzipSync } = await import("node:zlib"); return gunzipSync(Buffer.from(await r.arrayBuffer())).toString("utf8"); } return r.text(); };
  let type = "xml";
  const walk = async (u: string, depth: number) => {
    if (seen.has(u) || depth > 5 || out.length >= max) return; seen.add(u);
    let body: string; try { body = await fetchBody(u); } catch (e) { errors.push(`${u}: ${(e as Error).message}`); return; }
    const t = body.trim();
    if (t.startsWith("<") && /<(urlset|sitemapindex|rss|feed)/i.test(t.slice(0, 2000))) {
      const x = parser.parse(t) as Record<string, unknown>;
      if (x.sitemapindex) { type = "index"; sitemaps.push(u); const sm = (x.sitemapindex as { sitemap?: unknown }).sitemap; const arr = Array.isArray(sm) ? sm : sm ? [sm] : []; for (const s of arr as { loc: string }[]) if (o.followIndex !== false) await walk(String(s.loc).trim(), depth + 1); else out.push({ loc: String(s.loc).trim(), source: u }); return; }
      if (x.urlset) { const us = (x.urlset as { url?: unknown }).url; const arr = Array.isArray(us) ? us : us ? [us] : []; for (const e of arr as { loc: string; lastmod?: string }[]) { if (out.length >= max) break; out.push({ loc: String(e.loc).trim(), lastmod: e.lastmod ? String(e.lastmod) : undefined, source: u }); } return; }
      if (x.rss) { type = "rss"; const items = ((x.rss as { channel?: { item?: unknown } }).channel?.item ?? []) as { link: string; pubDate?: string }[]; for (const it of Array.isArray(items) ? items : [items]) out.push({ loc: String(it.link).trim(), lastmod: it.pubDate, source: u }); return; }
      if (x.feed) { type = "atom"; const entries = ((x.feed as { entry?: unknown }).entry ?? []) as { link?: { "@_href"?: string } | { "@_href"?: string }[]; updated?: string }[]; for (const e of Array.isArray(entries) ? entries : [entries]) { const l = Array.isArray(e.link) ? e.link[0] : e.link; if (l?.["@_href"]) out.push({ loc: l["@_href"], lastmod: e.updated, source: u }); } return; }
    }
    // HTML sitemap: collect same-host links
    type = "html";
    const cheerio = await import("cheerio"); const $ = cheerio.load(t); const host = new URL(u).host;
    $("a[href]").each((_, a) => { try { const h = new URL($(a).attr("href")!, u); if (h.host === host && !seen.has(h.href) && out.length < max) out.push({ loc: h.href.split("#")[0], source: u }); } catch {} });
  };
  await walk(url, 0);
  const uniq = new Map<string, { loc: string; lastmod?: string; source: string }>(); for (const r of out) if (!uniq.has(r.loc)) uniq.set(r.loc, r);
  return { urls: Array.from(uniq.values()), sitemaps, type, errors };
}

/* ---------------- Embedding database ---------------- */
export async function semanticSearch(ws: number, query: string, namespace?: string, limit = 50) {
  const { embed, cosine } = await import("../ai");
  const { vectors, model } = await embed([query]);
  const rows = getDb().prepare(`SELECT id, namespace, text, vector, meta FROM embeddings WHERE workspace_id=? AND model=? ${namespace ? "AND namespace=?" : ""}`).all(...(namespace ? [ws, model, namespace] : [ws, model])) as { id: number; namespace: string; text: string; vector: Buffer; meta: string }[];
  return rows.map((r) => ({ id: r.id, namespace: r.namespace, text: r.text, meta: r.meta, similarity: Number(cosine(vectors[0], Array.from(new Float32Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength / 4))).toFixed(4)) })).sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

export { getReport, updateReport, addCost, appendLog, addItems };
