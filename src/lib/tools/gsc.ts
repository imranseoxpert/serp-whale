import { getDb, j, nowIso, log } from "../db";
import { gapi, SCOPES } from "../google";
import { daysAgoIso, todayIso } from "../util";
import { embedCached } from "./semantic-clustering";
import { clusterVectors } from "../cluster";

export type Property = { id: number; workspace_id: number; site_url: string; service_account_id: number; last_sync: string | null; created_at: string };
export function getProperty(id: number) { return getDb().prepare("SELECT * FROM gsc_properties WHERE id=?").get(id) as Property | undefined; }
export function listProperties(ws: number) { return getDb().prepare("SELECT p.*, (SELECT COUNT(*) FROM gsc_rows r WHERE r.property_id=p.id) rows, (SELECT MIN(date) FROM gsc_rows r WHERE r.property_id=p.id) first_date, (SELECT MAX(date) FROM gsc_rows r WHERE r.property_id=p.id) last_date FROM gsc_properties p WHERE workspace_id=? ORDER BY site_url").all(ws) as (Property & { rows: number; first_date: string | null; last_date: string | null })[]; }

export async function availableSites(saId: number): Promise<{ siteUrl: string; permissionLevel: string }[]> {
  const r = await gapi<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(saId, SCOPES.gsc, "https://www.googleapis.com/webmasters/v3/sites");
  return r.siteEntry ?? [];
}

/** Pull query+page rows for a date range (daily granularity), stored locally for unlimited history. */
export async function syncProperty(id: number, o: { from?: string; to?: string; full?: boolean } = {}) {
  const p = getProperty(id); if (!p) throw new Error("Property not found");
  const db = getDb();
  const lastRow = db.prepare("SELECT MAX(date) d FROM gsc_rows WHERE property_id=?").get(id) as { d: string | null };
  const from = o.from ?? (o.full || !lastRow.d ? daysAgoIso(480) : lastRow.d);
  const to = o.to ?? daysAgoIso(2);
  if (from > to) return { rows: 0, from, to };
  const enc = encodeURIComponent(p.site_url);
  let total = 0;
  const ins = db.prepare("INSERT OR REPLACE INTO gsc_rows (property_id, date, query, page, country, device, clicks, impressions, ctr, position) VALUES (?,?,?,?,?,?,?,?,?,?)");
  // chunk the range by ~30 days to keep each request under the 25k-row cap with pagination
  const start = new Date(from + "T00:00:00Z");
  const end = new Date(to + "T00:00:00Z");
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 30)) {
    const e = new Date(Math.min(end.getTime(), d.getTime() + 29 * 86400000));
    let startRow = 0;
    for (;;) {
      const r = await gapi<{ rows?: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] }>(p.service_account_id, SCOPES.gsc, `https://www.googleapis.com/webmasters/v3/sites/${enc}/searchAnalytics/query`, { body: { startDate: d.toISOString().slice(0, 10), endDate: e.toISOString().slice(0, 10), dimensions: ["date", "query", "page"], rowLimit: 25000, startRow, dataState: "final" } });
      const rows = r.rows ?? [];
      const tx = db.transaction(() => { for (const row of rows) ins.run(id, row.keys[0], row.keys[1], row.keys[2], "", "", row.clicks, row.impressions, row.ctr, row.position); });
      tx();
      total += rows.length;
      if (rows.length < 25000) break;
      startRow += 25000;
    }
  }
  db.prepare("UPDATE gsc_properties SET last_sync=? WHERE id=?").run(nowIso(), id);
  log("gsc", id, `Synced ${total} rows ${from} → ${to}`);
  return { rows: total, from, to };
}

export function syncDueProperties() {
  const rows = getDb().prepare("SELECT id FROM gsc_properties WHERE last_sync IS NULL OR last_sync < datetime('now','-1 day')").all() as { id: number }[];
  for (const r of rows) syncProperty(r.id).catch((e) => log("gsc", r.id, `Auto-sync failed: ${(e as Error).message}`, "error"));
}

export type Filters = { from: string; to: string; query?: string; queryMode?: "contains" | "not_contains" | "regex" | "exact"; page?: string; pageMode?: "contains" | "not_contains" | "regex" | "exact"; minImpressions?: number; posMin?: number; posMax?: number };

function where(pid: number, f: Filters): { sql: string; args: unknown[] } {
  const parts = ["property_id = ?", "date >= ?", "date <= ?"]; const args: unknown[] = [pid, f.from, f.to];
  const str = (col: string, v?: string, mode?: string) => { if (!v) return; if (mode === "regex") { parts.push(`${col} REGEXP ?`); args.push(v); } else if (mode === "exact") { parts.push(`${col} = ?`); args.push(v); } else if (mode === "not_contains") { parts.push(`${col} NOT LIKE ?`); args.push(`%${v}%`); } else { parts.push(`${col} LIKE ?`); args.push(`%${v}%`); } };
  str("query", f.query, f.queryMode); str("page", f.page, f.pageMode);
  return { sql: parts.join(" AND "), args };
}

let regexpReady = false;
function ensureRegexp() { if (regexpReady) return; getDb().function("REGEXP", { deterministic: true }, (pattern: unknown, value: unknown) => { try { return new RegExp(String(pattern), "i").test(String(value ?? "")) ? 1 : 0; } catch { return 0; } }); regexpReady = true; }

export function performance(pid: number, f: Filters) {
  ensureRegexp();
  const db = getDb(); const w = where(pid, f);
  const having = f.minImpressions ? ` HAVING SUM(impressions) >= ${Number(f.minImpressions)}` : "";
  const posH = (f.posMin || f.posMax) ? `${having ? " AND" : " HAVING"} ${f.posMin ? `SUM(position*impressions)/SUM(impressions) >= ${Number(f.posMin)}` : "1=1"} AND ${f.posMax ? `SUM(position*impressions)/SUM(impressions) <= ${Number(f.posMax)}` : "1=1"}` : "";
  const daily = db.prepare(`SELECT date, SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE ${w.sql} GROUP BY date ORDER BY date`).all(...w.args);
  const totals = db.prepare(`SELECT SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position, COUNT(DISTINCT query) queries, COUNT(DISTINCT page) pages FROM gsc_rows WHERE ${w.sql}`).get(...w.args);
  const queries = db.prepare(`SELECT query, SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position, COUNT(DISTINCT page) pages FROM gsc_rows WHERE ${w.sql} GROUP BY query${having}${posH} ORDER BY clicks DESC LIMIT 5000`).all(...w.args);
  const pages = db.prepare(`SELECT page, SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position, COUNT(DISTINCT query) queries FROM gsc_rows WHERE ${w.sql} GROUP BY page${having} ORDER BY clicks DESC LIMIT 5000`).all(...w.args);
  // previous period for comparison
  const span = (new Date(f.to).getTime() - new Date(f.from).getTime()) / 86400000 + 1;
  const pf = { ...f, from: daysAgoIso(Math.round((Date.now() - new Date(f.from).getTime()) / 86400000) + span), to: daysAgoIso(Math.round((Date.now() - new Date(f.from).getTime()) / 86400000) + 1) };
  const pw = where(pid, pf);
  const prevTotals = db.prepare(`SELECT SUM(clicks) clicks, SUM(impressions) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE ${pw.sql}`).get(...pw.args);
  const prevQueries = new Map((db.prepare(`SELECT query, SUM(clicks) clicks, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE ${pw.sql} GROUP BY query`).all(...pw.args) as { query: string; clicks: number; position: number }[]).map((r) => [r.query, r]));
  return { daily, totals, prevTotals, queries: (queries as Record<string, unknown>[]).map((q) => ({ ...q, prev_clicks: prevQueries.get(String(q.query))?.clicks ?? null, prev_position: prevQueries.get(String(q.query))?.position ?? null })), pages, annotations: db.prepare("SELECT * FROM annotations WHERE owner_type='gsc' AND owner_id=? ORDER BY date").all(pid) };
}

/** Queries where 2+ pages each got a meaningful share of impressions. */
export function cannibalization(pid: number, from: string, to: string, minImpressions = 50) {
  const rows = getDb().prepare("SELECT query, page, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position, COUNT(DISTINCT date) days FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY query, page HAVING SUM(impressions) >= 5").all(pid, from, to) as { query: string; page: string; clicks: number; impressions: number; position: number; days: number }[];
  const byQ = new Map<string, typeof rows>();
  for (const r of rows) byQ.set(r.query, [...(byQ.get(r.query) ?? []), r]);
  const out: { query: string; impressions: number; clicks: number; pages: { page: string; clicks: number; impressions: number; position: number; share: number }[]; severity: number }[] = [];
  for (const [query, ps] of byQ) {
    if (ps.length < 2) continue;
    const imp = ps.reduce((s, p) => s + p.impressions, 0);
    if (imp < minImpressions) continue;
    const pages = ps.map((p) => ({ page: p.page, clicks: p.clicks, impressions: p.impressions, position: Number(p.position.toFixed(1)), share: p.impressions / imp })).sort((a, b) => b.impressions - a.impressions);
    if (pages[1].share < 0.1) continue;
    out.push({ query, impressions: imp, clicks: ps.reduce((s, p) => s + p.clicks, 0), pages, severity: Number((pages[1].share * imp).toFixed(0)) });
  }
  return out.sort((a, b) => b.severity - a.severity);
}

/* ---------------- URL inspection / indexing ---------------- */
export async function inspect(pid: number, urls: string[]) {
  const p = getProperty(pid)!; const db = getDb(); const out: Record<string, unknown>[] = [];
  for (const url of urls.slice(0, 2000)) {
    try {
      const r = await gapi<{ inspectionResult: { indexStatusResult: Record<string, unknown>; mobileUsabilityResult?: Record<string, unknown> } }>(p.service_account_id, SCOPES.gsc, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { body: { inspectionUrl: url, siteUrl: p.site_url } });
      const s = r.inspectionResult.indexStatusResult;
      db.prepare("INSERT OR REPLACE INTO gsc_inspections (property_id, url, verdict, coverage_state, indexing_state, last_crawl, robots, canonical_google, canonical_user, raw, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(pid, url, s.verdict, s.coverageState, s.indexingState, s.lastCrawlTime, s.robotsTxtState, s.googleCanonical, s.userCanonical, JSON.stringify(r.inspectionResult), nowIso());
      out.push({ url, ...s });
    } catch (e) { db.prepare("INSERT OR REPLACE INTO gsc_inspections (property_id, url, verdict, coverage_state, raw, checked_at) VALUES (?,?,?,?,?,?)").run(pid, url, "ERROR", (e as Error).message, "{}", nowIso()); out.push({ url, verdict: "ERROR", coverageState: (e as Error).message }); }
  }
  return out;
}
export function inspections(pid: number) { return getDb().prepare("SELECT property_id, url, verdict, coverage_state, indexing_state, last_crawl, robots, canonical_google, canonical_user, checked_at FROM gsc_inspections WHERE property_id=? ORDER BY checked_at DESC").all(pid); }

export async function submitIndexing(saId: number, urls: string[], type: "URL_UPDATED" | "URL_DELETED", ws: number) {
  const db = getDb(); const out: { url: string; status: string; response: string }[] = [];
  for (const url of urls) {
    try { const r = await gapi(saId, SCOPES.indexing, "https://indexing.googleapis.com/v3/urlNotifications:publish", { body: { url, type } }); out.push({ url, status: "ok", response: JSON.stringify(r).slice(0, 300) }); db.prepare("INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)").run(ws, "google", url, type, "ok", JSON.stringify(r).slice(0, 500)); }
    catch (e) { out.push({ url, status: "error", response: (e as Error).message }); db.prepare("INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)").run(ws, "google", url, type, "error", (e as Error).message); }
  }
  return out;
}

export async function sitemaps(pid: number) { const p = getProperty(pid)!; const r = await gapi<{ sitemap?: Record<string, unknown>[] }>(p.service_account_id, SCOPES.gsc, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(p.site_url)}/sitemaps`); return r.sitemap ?? []; }
export async function submitSitemap(pid: number, feed: string) { const p = getProperty(pid)!; await gapi(p.service_account_id, SCOPES.gscFull, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(p.site_url)}/sitemaps/${encodeURIComponent(feed)}`, { method: "PUT" }); return { ok: true }; }

/* ---------------- topic clusters ---------------- */
export async function topicClusters(pid: number, ws: number, from: string, to: string, threshold = 0.8, limit = 1500) {
  const rows = getDb().prepare("SELECT query, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY query ORDER BY impressions DESC LIMIT ?").all(pid, from, to, limit) as { query: string; clicks: number; impressions: number; position: number }[];
  const vecs = await embedCached(ws, rows.map((r) => r.query));
  const clusters = clusterVectors(rows.map((r) => ({ key: r.query, vec: vecs.get(r.query) ?? [] })).filter((x) => x.vec.length), threshold);
  const m = new Map(rows.map((r) => [r.query, r]));
  return clusters.map((c, i) => { const ms = c.members.map((x) => m.get(x.key)!); const imp = ms.reduce((s, r) => s + r.impressions, 0); return { id: i, topic: c.leader, queries: ms.length, clicks: ms.reduce((s, r) => s + r.clicks, 0), impressions: imp, position: Number((ms.reduce((s, r) => s + r.position * r.impressions, 0) / Math.max(1, imp)).toFixed(1)), members: ms.map((r) => ({ query: r.query, clicks: r.clicks, impressions: r.impressions, position: Number(r.position.toFixed(1)) })) }; }).sort((a, b) => b.impressions - a.impressions);
}

/* ---------------- SEO tests ---------------- */
export type SeoTest = { id: number; workspace_id: number; property_id: number; name: string; type: "time" | "url_switch" | "split"; config: string; start_date: string; end_date: string | null; status: string; created_at: string };
export function testResult(t: SeoTest) {
  const db = getDb(); const c = j<{ pages?: string[]; from_pages?: string[]; to_pages?: string[]; control?: string[]; variant?: string[]; baseline_days?: number }>(t.config, {});
  const end = t.end_date ?? daysAgoIso(2);
  const days = Math.max(1, Math.round((new Date(end).getTime() - new Date(t.start_date).getTime()) / 86400000) + 1);
  const bdays = c.baseline_days ?? days;
  const bFrom = daysAgoIso(Math.round((Date.now() - new Date(t.start_date).getTime()) / 86400000) + bdays), bTo = daysAgoIso(Math.round((Date.now() - new Date(t.start_date).getTime()) / 86400000) + 1);
  const agg = (pages: string[], from: string, to: string) => { if (!pages.length) return { clicks: 0, impressions: 0, ctr: 0, position: 0 }; const r = db.prepare(`SELECT COALESCE(SUM(clicks),0) clicks, COALESCE(SUM(impressions),0) impressions, SUM(clicks)*1.0/MAX(1,SUM(impressions)) ctr, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND page IN (${pages.map(() => "?").join(",")})`).get(t.property_id, from, to, ...pages) as { clicks: number; impressions: number; ctr: number; position: number }; return r; };
  const daily = (pages: string[], from: string, to: string) => pages.length ? db.prepare(`SELECT date, SUM(clicks) clicks, SUM(impressions) impressions FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND page IN (${pages.map(() => "?").join(",")}) GROUP BY date ORDER BY date`).all(t.property_id, from, to, ...pages) : [];
  const pct = (a: number, b: number) => (b ? Number((((a - b) / b) * 100).toFixed(1)) : null);
  if (t.type === "time") { const before = agg(c.pages ?? [], bFrom, bTo), after = agg(c.pages ?? [], t.start_date, end); return { before, after, change: { clicks: pct(after.clicks, before.clicks), impressions: pct(after.impressions, before.impressions), ctr: pct(after.ctr, before.ctr), position: before.position ? Number((after.position - before.position).toFixed(2)) : null }, series: daily(c.pages ?? [], bFrom, end), periods: { baseline: [bFrom, bTo], test: [t.start_date, end] } }; }
  if (t.type === "url_switch") { const before = agg(c.from_pages ?? [], bFrom, bTo), after = agg(c.to_pages ?? [], t.start_date, end); const old = agg(c.from_pages ?? [], t.start_date, end); return { before, after, old_after: old, change: { clicks: pct(after.clicks + old.clicks, before.clicks), impressions: pct(after.impressions + old.impressions, before.impressions), ctr: pct(after.ctr, before.ctr), position: before.position ? Number((after.position - before.position).toFixed(2)) : null }, series: daily([...(c.from_pages ?? []), ...(c.to_pages ?? [])], bFrom, end), periods: { baseline: [bFrom, bTo], test: [t.start_date, end] } }; }
  const cb = agg(c.control ?? [], bFrom, bTo), ca = agg(c.control ?? [], t.start_date, end), vb = agg(c.variant ?? [], bFrom, bTo), va = agg(c.variant ?? [], t.start_date, end);
  const uplift = (vbv: number, vav: number, cbv: number, cav: number) => (vbv && cbv ? Number(((vav / vbv - cav / cbv) * 100).toFixed(1)) : null);
  return { control: { before: cb, after: ca }, variant: { before: vb, after: va }, uplift: { clicks: uplift(vb.clicks, va.clicks, cb.clicks, ca.clicks), impressions: uplift(vb.impressions, va.impressions, cb.impressions, ca.impressions) }, series: daily(c.variant ?? [], bFrom, end), control_series: daily(c.control ?? [], bFrom, end), periods: { baseline: [bFrom, bTo], test: [t.start_date, end] } };
}

/* ---------------- GSC rank tracker ---------------- */
export function gscTrackerData(id: number, from: string, to: string) {
  const db = getDb();
  const t = db.prepare("SELECT * FROM gsc_trackers WHERE id=?").get(id) as { id: number; name: string; property_id: number; keywords: string; tags: string } | undefined;
  if (!t) throw new Error("Tracker not found");
  const kws = j<string[]>(t.keywords, []);
  const rows = kws.length ? (db.prepare(`SELECT query, date, SUM(clicks) clicks, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND query IN (${kws.map(() => "?").join(",")}) GROUP BY query, date ORDER BY date`).all(t.property_id, from, to, ...kws) as { query: string; date: string; clicks: number; impressions: number; position: number }[]) : [];
  const byKw = new Map<string, typeof rows>(); for (const r of rows) byKw.set(r.query, [...(byKw.get(r.query) ?? []), r]);
  const pageOf = new Map((kws.length ? db.prepare(`SELECT query, page, SUM(impressions) imp FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? AND query IN (${kws.map(() => "?").join(",")}) GROUP BY query, page ORDER BY imp DESC`).all(t.property_id, from, to, ...kws) as { query: string; page: string }[] : []).reverse().map((r) => [r.query, r.page]));
  const keywords = kws.map((k) => { const s = byKw.get(k) ?? []; const last7 = s.slice(-7), prev7 = s.slice(-14, -7); const avg = (arr: typeof s) => arr.length ? arr.reduce((a, b) => a + b.position * b.impressions, 0) / Math.max(1, arr.reduce((a, b) => a + b.impressions, 0)) : null; const cur = avg(last7), prev = avg(prev7), first = avg(s.slice(0, 7)); return { keyword: k, position: cur != null ? Number(cur.toFixed(1)) : null, prev_position: prev != null ? Number(prev.toFixed(1)) : null, start_position: first != null ? Number(first.toFixed(1)) : null, clicks: s.reduce((a, b) => a + b.clicks, 0), impressions: s.reduce((a, b) => a + b.impressions, 0), page: pageOf.get(k) ?? null, series: s.map((x) => ({ date: x.date, position: Number(x.position.toFixed(1)), clicks: x.clicks })), seen: s.length > 0 }; });
  const dates = Array.from(new Set(rows.map((r) => r.date))).sort();
  const series = dates.map((d) => { const day = rows.filter((r) => r.date === d); const imp = day.reduce((s, r) => s + r.impressions, 0); return { date: d, avg_position: Number((day.reduce((s, r) => s + r.position * r.impressions, 0) / Math.max(1, imp)).toFixed(2)), clicks: day.reduce((s, r) => s + r.clicks, 0), impressions: imp, top3: keywords.filter((k) => { const x = k.series.find((y) => y.date === d); return x && x.position <= 3; }).length, top10: keywords.filter((k) => { const x = k.series.find((y) => y.date === d); return x && x.position <= 10; }).length }; });
  return { tracker: { ...t, keywords: kws, tags: j(t.tags, []) }, keywords, series };
}

/* ---------------- internal links ---------------- */
export async function internalLinkSuggestions(pid: number, ws: number, o: { sitemapUrls: string[]; from: string; to: string; maxPages?: number }) {
  const db = getDb();
  // 1. target pages: ranking 4–20 with impressions
  const targets = db.prepare("SELECT page, query, SUM(impressions) impressions, SUM(position*impressions)/MAX(1,SUM(impressions)) position FROM gsc_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY page, query HAVING position BETWEEN 4 AND 20 AND impressions >= 20 ORDER BY impressions DESC LIMIT 300").all(pid, o.from, o.to) as { page: string; query: string; impressions: number; position: number }[];
  const byPage = new Map<string, { page: string; queries: { query: string; impressions: number; position: number }[] }>();
  for (const t of targets) { const x = byPage.get(t.page) ?? { page: t.page, queries: [] }; if (x.queries.length < 5) x.queries.push({ query: t.query, impressions: t.impressions, position: Number(t.position.toFixed(1)) }); byPage.set(t.page, x); }
  // 2. crawl candidate source pages (sitemap) and index their text + links
  const cheerio = await import("cheerio");
  const sources = o.sitemapUrls.slice(0, o.maxPages ?? 150);
  const crawled: { url: string; text: string; links: Set<string>; sentences: string[] }[] = [];
  const { pMap } = await import("../util");
  await pMap(sources, async (u) => { try { const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 Serpsmith" }, signal: AbortSignal.timeout(15000) }); const html = await r.text(); const $ = cheerio.load(html); $("script,style,nav,footer,header,noscript").remove(); const links = new Set<string>(); $("a[href]").each((_, a) => { try { links.add(new URL($(a).attr("href")!, u).href.split("#")[0]); } catch {} }); const text = ($("main, article").text() || $("body").text()).replace(/\s+/g, " ").trim(); const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.length > 40 && s.length < 400); crawled.push({ url: u, text: text.toLowerCase(), links, sentences }); } catch {} }, 6);
  const inbound = new Map<string, number>(); for (const c of crawled) for (const l of c.links) inbound.set(l, (inbound.get(l) ?? 0) + 1);
  const norm = (u: string) => u.replace(/\/$/, "");
  const suggestions: { target: string; source: string; query: string; sentence: string; anchor: string; inbound: number; impressions: number; position: number }[] = [];
  for (const t of byPage.values()) {
    for (const c of crawled) {
      if (norm(c.url) === norm(t.page)) continue;
      if (Array.from(c.links).some((l) => norm(l) === norm(t.page))) continue;
      for (const q of t.queries) {
        const sent = c.sentences.find((s) => s.toLowerCase().includes(q.query.toLowerCase()));
        if (sent) { suggestions.push({ target: t.page, source: c.url, query: q.query, sentence: sent, anchor: q.query, inbound: inbound.get(t.page) ?? 0, impressions: q.impressions, position: q.position }); break; }
      }
    }
  }
  const orphans = sources.filter((u) => !(inbound.get(u) ?? 0)).slice(0, 200);
  return { suggestions: suggestions.sort((a, b) => a.inbound - b.inbound || b.impressions - a.impressions).slice(0, 500), orphans, crawled: crawled.length, targets: byPage.size };
}

/* ---------------- GA4 ---------------- */
export async function ga4Sync(id: number, full = false) {
  const db = getDb();
  const p = db.prepare("SELECT * FROM ga4_properties WHERE id=?").get(id) as { id: number; property_id: string; service_account_id: number } | undefined;
  if (!p) throw new Error("GA4 property not found");
  const last = db.prepare("SELECT MAX(date) d FROM ga4_rows WHERE property_id=?").get(id) as { d: string | null };
  const start = full || !last.d ? daysAgoIso(480) : last.d;
  const r = await gapi<{ rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] }>(p.service_account_id, SCOPES.ga4, `https://analyticsdata.googleapis.com/v1beta/properties/${p.property_id.replace(/^properties\//, "")}:runReport`, { body: { dateRanges: [{ startDate: start, endDate: daysAgoIso(1) }], dimensions: [{ name: "date" }, { name: "landingPagePlusQueryString" }, { name: "sessionDefaultChannelGroup" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "keyEvents" }, { name: "totalRevenue" }], limit: 250000 } });
  const ins = db.prepare("INSERT OR REPLACE INTO ga4_rows (property_id, date, landing_page, channel, sessions, users, key_events, revenue) VALUES (?,?,?,?,?,?,?,?)");
  const tx = db.transaction(() => { for (const row of r.rows ?? []) { const d = row.dimensionValues[0].value; ins.run(id, `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, row.dimensionValues[1].value.split("?")[0], row.dimensionValues[2].value, Number(row.metricValues[0].value), Number(row.metricValues[1].value), Number(row.metricValues[2].value), Number(row.metricValues[3].value)); } });
  tx();
  db.prepare("UPDATE ga4_properties SET last_sync=? WHERE id=?").run(nowIso(), id);
  return { rows: r.rows?.length ?? 0 };
}
export function ga4Summary(id: number, from: string, to: string) {
  const db = getDb();
  return { daily: db.prepare("SELECT date, SUM(CASE WHEN channel='Organic Search' THEN sessions ELSE 0 END) organic, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY date ORDER BY date").all(id, from, to), channels: db.prepare("SELECT channel, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY channel ORDER BY sessions DESC").all(id, from, to), pages: db.prepare("SELECT landing_page, SUM(CASE WHEN channel='Organic Search' THEN sessions ELSE 0 END) organic, SUM(sessions) sessions, SUM(key_events) key_events, SUM(revenue) revenue FROM ga4_rows WHERE property_id=? AND date>=? AND date<=? GROUP BY landing_page ORDER BY organic DESC LIMIT 1000").all(id, from, to) };
}
export { todayIso };
