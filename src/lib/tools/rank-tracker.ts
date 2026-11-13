import { getDb, j, nowIso, log } from "../db";
import { fetchSerp, normalizeSerp, resolveGoogleUrls, type Serp } from "../serp";
import { taskPost, registerTaskHandler, type StoredTask } from "../dataforseo";
import { matchesDomain, cleanDomain, pMap } from "../util";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { getSetting } from "../settings";

export type Tracker = { id: number; workspace_id: number; name: string; domain: string; include_subdomains: number; engine: string; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; depth: number; business_name: string | null; paa_depth: number; track_pixels: number; priority: number; mode: "live" | "queue" | "own_ip" | "proxies"; competitors: string; schedule_days: number; schedule_hour: number; schedule_weekdays: string; timezone: string; last_run_at: string | null; tags: string; ga4_property: string | null; created_at: string };
export type TrackerKeyword = { id: number; tracker_id: number; keyword: string; tags: string; weight: number; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; enabled: number };
export type Snapshot = { id: number; tracker_id: number; status: string; cost: number; total: number; done: number; type: string; created_at: string };
export type Result = { id: number; snapshot_id: number; keyword_id: number; position: number | null; url: string | null; title: string | null; local_pack_position: number | null; pixels_top: number | null; paa_cited: number; poisoned: number; serp_features: string; competitors: string; top_results: string; created_at: string };

const CTR = [0.28, 0.15, 0.11, 0.08, 0.07, 0.05, 0.04, 0.03, 0.03, 0.02];
export const ctrWeight = (pos: number | null) => (pos && pos <= 10 ? CTR[pos - 1] : pos && pos <= 20 ? 0.01 : 0);

export function getTracker(id: number) { return getDb().prepare("SELECT * FROM rank_trackers WHERE id=?").get(id) as Tracker | undefined; }
export function trackerKeywords(id: number, onlyEnabled = false) { return getDb().prepare(`SELECT * FROM rank_keywords WHERE tracker_id=? ${onlyEnabled ? "AND enabled=1" : ""} ORDER BY keyword`).all(id) as TrackerKeyword[]; }
export function snapshots(id: number) { return getDb().prepare("SELECT * FROM rank_snapshots WHERE tracker_id=? ORDER BY created_at").all(id) as Snapshot[]; }

export function createTracker(ws: number, t: Partial<Tracker> & { keywords?: string[] }) {
  const db = getDb();
  const r = db.prepare(`INSERT INTO rank_trackers (workspace_id, name, domain, include_subdomains, engine, location_code, location_name, language_code, device, depth, business_name, paa_depth, track_pixels, priority, mode, competitors, schedule_days, schedule_hour, schedule_weekdays, timezone, tags, ga4_property) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    ws, t.name || cleanDomain(t.domain!), cleanDomain(t.domain!), t.include_subdomains ?? 1, t.engine ?? "google", t.location_code ?? 2840, t.location_name ?? "United States", t.language_code ?? "en", t.device ?? "desktop", t.depth ?? 100, t.business_name || null, t.paa_depth ?? 0, t.track_pixels ?? 0, t.priority ?? 1, t.mode ?? "live", t.competitors ?? "[]", t.schedule_days ?? 0, t.schedule_hour ?? 6, t.schedule_weekdays ?? "[]", t.timezone ?? "UTC", t.tags ?? "[]", t.ga4_property ?? null);
  const id = Number(r.lastInsertRowid);
  if (t.keywords?.length) addKeywords(id, t.keywords);
  return id;
}

export function updateTracker(id: number, patch: Record<string, unknown>) {
  const allowed = ["name", "domain", "include_subdomains", "location_code", "location_name", "language_code", "device", "business_name", "paa_depth", "track_pixels", "priority", "mode", "competitors", "schedule_days", "schedule_hour", "schedule_weekdays", "timezone", "tags", "ga4_property", "depth"];
  const sets: string[] = []; const vals: unknown[] = [];
  for (const k of allowed) if (k in patch) { sets.push(`${k}=?`); vals.push(typeof patch[k] === "object" ? JSON.stringify(patch[k]) : patch[k]); }
  if (!sets.length) return;
  vals.push(id);
  getDb().prepare(`UPDATE rank_trackers SET ${sets.join(",")} WHERE id=?`).run(...vals);
}

export function deleteTracker(id: number) {
  const db = getDb();
  db.prepare("DELETE FROM rank_results WHERE snapshot_id IN (SELECT id FROM rank_snapshots WHERE tracker_id=?)").run(id);
  db.prepare("DELETE FROM rank_snapshots WHERE tracker_id=?").run(id);
  db.prepare("DELETE FROM rank_keywords WHERE tracker_id=?").run(id);
  db.prepare("DELETE FROM annotations WHERE owner_type='rank_tracker' AND owner_id=?").run(id);
  db.prepare("DELETE FROM rank_trackers WHERE id=?").run(id);
}

export function cloneTracker(id: number, name?: string) {
  const t = getTracker(id)!;
  const kws = trackerKeywords(id);
  const nid = createTracker(t.workspace_id, { ...t, name: name ?? t.name + " (copy)", keywords: kws.map((k) => k.keyword) });
  const db = getDb();
  for (const k of kws) db.prepare("UPDATE rank_keywords SET tags=?, weight=?, volume=?, cpc=?, kd=?, intent=? WHERE tracker_id=? AND keyword=?").run(k.tags, k.weight, k.volume, k.cpc, k.kd, k.intent, nid, k.keyword);
  return nid;
}

export function addKeywords(trackerId: number, keywords: string[], tags: string[] = []) {
  const db = getDb();
  const ins = db.prepare("INSERT OR IGNORE INTO rank_keywords (tracker_id, keyword, tags) VALUES (?,?,?)");
  let added = 0;
  const tx = db.transaction(() => { for (const k of keywords) { const kw = k.trim().toLowerCase(); if (kw && ins.run(trackerId, kw, JSON.stringify(tags)).changes) added++; } });
  tx();
  return added;
}

export function deleteSnapshot(sid: number) {
  getDb().prepare("DELETE FROM rank_results WHERE snapshot_id=?").run(sid);
  getDb().prepare("DELETE FROM rank_snapshots WHERE id=?").run(sid);
}

/* ------------------------------ Running ------------------------------ */

function analyzeSerp(t: Tracker, serp: Serp) {
  const mine = serp.organic.filter((o) => o.url && matchesDomain(o.url, t.domain, !!t.include_subdomains));
  const best = mine.sort((a, b) => a.position - b.position)[0];
  const comps = j<string[]>(t.competitors, []);
  const competitors: Record<string, { position: number; url: string } | null> = {};
  for (const c of comps) {
    const [dom] = c.split("|");
    const hit = serp.organic.find((o) => o.url && matchesDomain(o.url, dom, true));
    competitors[dom.trim()] = hit ? { position: hit.position, url: hit.url! } : null;
  }
  let lp: number | null = null;
  if (t.business_name) { const h = serp.local_pack.find((l) => l.title.toLowerCase() === t.business_name!.toLowerCase()); lp = h ? h.position : null; }
  const paaCited = serp.paa.some((p) => p.domain && matchesDomain(p.domain, t.domain, true));
  const features = serp.features.filter((f) => f !== "organic");
  const top = serp.organic.slice(0, 20).map((o) => ({ position: o.position, url: o.url, domain: o.domain, title: o.title }));
  return { position: best?.position ?? null, url: best?.url ?? null, title: best?.title ?? null, pixels_top: best?.pixels_top ?? null, local_pack_position: lp, paa_cited: paaCited ? 1 : 0, serp_features: JSON.stringify(features), competitors: JSON.stringify(competitors), top_results: JSON.stringify(top) };
}

function insertResult(snapshotId: number, keywordId: number, a: ReturnType<typeof analyzeSerp>) {
  getDb().prepare("INSERT INTO rank_results (snapshot_id, keyword_id, position, url, title, local_pack_position, pixels_top, paa_cited, serp_features, competitors, top_results) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(snapshotId, keywordId, a.position, a.url, a.title, a.local_pack_position, a.pixels_top, a.paa_cited, a.serp_features, a.competitors, a.top_results);
}

async function finishSnapshot(sid: number) {
  const db = getDb();
  const s = db.prepare("SELECT * FROM rank_snapshots WHERE id=?").get(sid) as Snapshot;
  db.prepare("UPDATE rank_snapshots SET status='done' WHERE id=?").run(sid);
  db.prepare("UPDATE rank_trackers SET last_run_at=? WHERE id=?").run(nowIso(), s.tracker_id);
  log("rank_tracker", s.tracker_id, `Snapshot #${sid} finished (${s.done}/${s.total}, $${s.cost.toFixed(4)})`);
  try { (await import("./automations")).fireTrigger("rank_tracker_done", s.tracker_id, { snapshotId: sid }); } catch {}
}

export async function runTracker(id: number, o: { keywordIds?: number[]; type?: "manual" | "scheduled" | "partial" } = {}) {
  const db = getDb();
  const t = getTracker(id);
  if (!t) throw new Error("Tracker not found");
  const running = db.prepare("SELECT id FROM rank_snapshots WHERE tracker_id=? AND status='running'").get(id);
  if (running) throw new Error("A run is already in progress for this tracker");
  let kws = trackerKeywords(id, true);
  if (o.keywordIds?.length) kws = kws.filter((k) => o.keywordIds!.includes(k.id));
  if (!kws.length) throw new Error("No enabled keywords");
  const sid = Number(db.prepare("INSERT INTO rank_snapshots (tracker_id, status, total, type) VALUES (?,?,?,?)").run(id, "running", kws.length, o.type ?? "manual").lastInsertRowid);
  log("rank_tracker", id, `Run started: ${kws.length} keywords via ${t.mode}`);
  const serpOpts = { location_code: t.location_code, language_code: t.language_code, device: t.device, depth: t.depth, paa_depth: t.paa_depth, calculate_rectangles: !!t.track_pixels, engine: (t.engine as "google" | "bing") ?? "google", tool: "rank-tracker", cacheSec: 0 };
  if (t.mode === "queue") {
    const tasks = kws.map((k) => { const task: Record<string, unknown> = { keyword: k.keyword, location_code: t.location_code, language_code: t.language_code, device: t.device, depth: t.depth, priority: t.priority, tag: `${sid}:${k.id}` }; if (t.paa_depth) task.people_also_ask_click_depth = t.paa_depth; if (t.track_pixels) task.calculate_rectangles = true; return task; });
    const ids = await taskPost("organic_serp", tasks, { tool: "rank-tracker", ownerType: "rank-tracker", ownerId: sid });
    const rejected = ids.filter((x) => !x).length;
    if (rejected) { db.prepare("UPDATE rank_snapshots SET total = total - ? WHERE id=?").run(rejected, sid); log("rank_tracker", id, `${rejected} tasks rejected by DataForSEO`, "warn"); }
    if (ids.length - rejected === 0) await finishSnapshot(sid);
    return sid;
  }
  (async () => {
    await pMap(kws, async (k) => {
      try {
        const serp = await fetchSerp(k.keyword, { ...serpOpts, method: t.mode === "own_ip" || t.mode === "proxies" ? t.mode : "dfs" });
        insertResult(sid, k.id, analyzeSerp(t, serp));
        db.prepare("UPDATE rank_snapshots SET done = done + 1, cost = cost + ? WHERE id=?").run(serp.cost, sid);
      } catch (e) {
        log("rank_tracker", id, `${k.keyword}: ${(e as Error).message}`, "error");
        db.prepare("UPDATE rank_snapshots SET done = done + 1 WHERE id=?").run(sid);
      }
    }, t.mode === "live" ? 6 : 1);
    await finishSnapshot(sid);
  })().catch((e) => log("rank_tracker", id, String(e), "error"));
  return sid;
}

registerTaskHandler("rank-tracker", async (task: StoredTask, result) => {
  const db = getDb();
  const sid = task.owner_id!;
  const snap = db.prepare("SELECT * FROM rank_snapshots WHERE id=?").get(sid) as Snapshot | undefined;
  if (!snap) return;
  const t = getTracker(snap.tracker_id);
  if (!t) return;
  const payload = j<{ tag?: string }>(task.payload, {});
  const kid = Number(String(payload.tag ?? "").split(":")[1]);
  if (result && kid) insertResult(sid, kid, analyzeSerp(t, await resolveGoogleUrls(normalizeSerp(result, task.cost))));
  else if (kid) log("rank_tracker", t.id, `${task.keyword}: ${task.error ?? task.state}`, "warn");
  db.prepare("UPDATE rank_snapshots SET done = done + 1, cost = cost + ? WHERE id=?").run(task.cost ?? 0, sid);
  const pending = (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='rank-tracker' AND owner_id=? AND id<>? AND state IN ('waiting','needs_confirmation','ready','importing')").get(sid, task.id) as { c: number }).c;
  if (pending === 0) await finishSnapshot(sid);
});

export async function runScheduled(id: number) {
  const t = getTracker(id);
  if (!t) return;
  const wd = j<number[]>(t.schedule_weekdays, []);
  if (wd.length && !wd.includes(new Date().getUTCDay())) return;
  try { await runTracker(id, { type: "scheduled" }); } catch (e) { log("rank_tracker", id, `Scheduled run skipped: ${(e as Error).message}`, "warn"); }
}

/* ------------------------------ Analysis ------------------------------ */

export function overview(id: number, o: { from?: string; to?: string } = {}) {
  const db = getDb();
  const t = getTracker(id)!;
  const kws = trackerKeywords(id);
  let snaps = snapshots(id).filter((s) => s.status === "done" || s.done > 0);
  if (o.from) snaps = snaps.filter((s) => s.created_at >= o.from!);
  if (o.to) snaps = snaps.filter((s) => s.created_at <= o.to! + " 23:59:59");
  const last = snaps[snaps.length - 1], prev = snaps[snaps.length - 2], first = snaps[0];
  const resFor = (sid?: number) => (sid ? (db.prepare("SELECT * FROM rank_results WHERE snapshot_id=?").all(sid) as Result[]) : []);
  const byKw = (rs: Result[]) => new Map(rs.map((r) => [r.keyword_id, r]));
  const L = byKw(resFor(last?.id)), P = byKw(resFor(prev?.id)), F = byKw(resFor(first?.id));
  const weightSum = kws.reduce((s, k) => s + (k.weight ?? 100), 0) || 1;
  const series = snaps.map((s) => {
    const rs = resFor(s.id);
    let wsum = 0, psum = 0, vis = 0, top3 = 0, top10 = 0, top20 = 0, top100 = 0;
    const wmap = new Map(kws.map((k) => [k.id, k.weight ?? 100]));
    for (const r of rs) { const w = wmap.get(r.keyword_id) ?? 100; if (w === 0) continue; const p = r.position ?? 101; wsum += w; psum += p * w; vis += ctrWeight(r.position) * w; if (r.position) { if (r.position <= 3) top3++; if (r.position <= 10) top10++; if (r.position <= 20) top20++; if (r.position <= 100) top100++; } }
    return { snapshot_id: s.id, date: s.created_at, avg_position: wsum ? Number((psum / wsum).toFixed(2)) : null, visibility: Number(((vis / (weightSum * CTR[0])) * 100).toFixed(2)), top3, top10, top20, top100, tracked: rs.length };
  });
  const rows = kws.map((k) => {
    const l = L.get(k.id), p = P.get(k.id), f = F.get(k.id);
    const pos = l?.position ?? null, prevPos = p?.position ?? null;
    const status = !l ? "–" : pos && !prevPos && p ? "new" : !pos && prevPos ? "lost" : !pos ? "100+" : null;
    const comps = j<Record<string, { position: number; url: string } | null>>(l?.competitors ?? "{}", {});
    const hist = snaps.slice(-30).map((s) => { const r = (db.prepare("SELECT position FROM rank_results WHERE snapshot_id=? AND keyword_id=?").get(s.id, k.id) as { position: number | null } | undefined); return r?.position ?? null; });
    return { id: k.id, keyword: k.keyword, tags: j<string[]>(k.tags, []), weight: k.weight, volume: k.volume, cpc: k.cpc, kd: k.kd, intent: k.intent, enabled: !!k.enabled, position: pos, prev_position: prevPos, diff: pos && prevPos ? prevPos - pos : null, start_position: f?.position ?? null, url: l?.url ?? null, title: l?.title ?? null, status, local_pack: l?.local_pack_position ?? null, pixels: l?.pixels_top ?? null, pixels_diff: l?.pixels_top != null && p?.pixels_top != null ? p.pixels_top - l.pixels_top : null, paa: !!l?.paa_cited, sf: j<string[]>(l?.serp_features ?? "[]", []), competitors: comps, history: hist, stale: last && !l };
  });
  const dist = (sid?: number, prevSid?: number) => { const rs = resFor(sid), pm = byKw(resFor(prevSid)); let top3 = 0, top10 = 0, top20 = 0, top100 = 0, nw = 0, lost = 0, up = 0, down = 0; for (const r of rs) { const pp = pm.get(r.keyword_id)?.position ?? null; if (r.position) { if (r.position <= 3) top3++; if (r.position <= 10) top10++; if (r.position <= 20) top20++; top100++; } if (r.position && !pp && prevSid) nw++; if (!r.position && pp) lost++; if (r.position && pp && r.position < pp) up++; if (r.position && pp && r.position > pp) down++; } return { top3, top10, top20, top100, new: nw, lost, improved: up, declined: down, total: rs.length }; };
  const annotations = db.prepare("SELECT * FROM annotations WHERE owner_type='rank_tracker' AND owner_id=? ORDER BY date").all(id);
  return { tracker: { ...t, competitors: j(t.competitors, []), tags: j(t.tags, []), schedule_weekdays: j(t.schedule_weekdays, []) }, snapshots: snaps, series, rows, distribution: dist(last?.id, prev?.id), annotations, running: db.prepare("SELECT * FROM rank_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1").get(id) ?? null };
}

export function pagesReport(id: number) {
  const db = getDb();
  const snaps = snapshots(id).filter((s) => s.status === "done");
  const last = snaps[snaps.length - 1], prev = snaps[snaps.length - 2];
  if (!last) return [];
  const L = db.prepare("SELECT * FROM rank_results WHERE snapshot_id=?").all(last.id) as Result[];
  const P = new Map((prev ? (db.prepare("SELECT * FROM rank_results WHERE snapshot_id=?").all(prev.id) as Result[]) : []).map((r) => [r.keyword_id, r]));
  const kws = new Map(trackerKeywords(id).map((k) => [k.id, k]));
  const pages = new Map<string, { url: string; keywords: { keyword: string; position: number; prev: number | null }[]; statuses: string[] }>();
  for (const r of L) {
    if (!r.url || !r.position) continue;
    const pg = pages.get(r.url) ?? { url: r.url, keywords: [], statuses: [] };
    const pp = P.get(r.keyword_id);
    const st = !pp || !pp.position ? "new" : pp.url !== r.url ? "changed" : r.position < pp.position ? "improved" : r.position > pp.position ? "declined" : "unchanged";
    pg.keywords.push({ keyword: kws.get(r.keyword_id)?.keyword ?? "", position: r.position, prev: pp?.position ?? null });
    pg.statuses.push(st);
    pages.set(r.url, pg);
  }
  for (const [kid, pp] of P) if (pp.url && pp.position && !L.find((r) => r.keyword_id === kid && r.url === pp.url)) { const pg = pages.get(pp.url) ?? { url: pp.url, keywords: [], statuses: [] }; pg.statuses.push("lost"); pages.set(pp.url, pg); }
  return Array.from(pages.values()).map((p) => ({ url: p.url, keywords: p.keywords.length, avg_position: p.keywords.length ? p.keywords.reduce((s, k) => s + k.position, 0) / p.keywords.length : null, status: p.statuses.includes("lost") && !p.keywords.length ? "lost" : p.statuses.every((s) => s === "new") ? "new" : p.statuses.includes("improved") && !p.statuses.includes("declined") ? "improved" : p.statuses.includes("declined") && !p.statuses.includes("improved") ? "declined" : "unchanged", list: p.keywords }));
}

export function competitorsDiscovery(id: number, o: { snapshotId?: number; depth?: number; ignore?: string[] } = {}) {
  const db = getDb();
  const t = getTracker(id)!;
  const snaps = snapshots(id).filter((s) => s.status === "done");
  const snap = o.snapshotId ? snaps.find((s) => s.id === o.snapshotId) : snaps[snaps.length - 1];
  if (!snap) return { snapshots: snaps, rows: [] };
  const rs = db.prepare("SELECT * FROM rank_results WHERE snapshot_id=?").all(snap.id) as Result[];
  const depth = o.depth ?? 20;
  const ignore = new Set((o.ignore ?? []).map(cleanDomain));
  const m = new Map<string, { domain: string; positions: number[]; vis: number }>();
  for (const r of rs) for (const it of j<{ position: number; domain: string }[]>(r.top_results, [])) {
    if (it.position > depth || !it.domain || ignore.has(it.domain)) continue;
    const d = m.get(it.domain) ?? { domain: it.domain, positions: [], vis: 0 };
    d.positions.push(it.position); d.vis += ctrWeight(it.position);
    m.set(it.domain, d);
  }
  const total = rs.length || 1;
  const rows = Array.from(m.values()).map((d) => { const avg = d.positions.reduce((a, b) => a + b, 0) / d.positions.length; const sd = Math.sqrt(d.positions.reduce((s, p) => s + (p - avg) ** 2, 0) / d.positions.length); return { domain: d.domain, keywords: d.positions.length, avg_position: Number(avg.toFixed(2)), std_dev: Number(sd.toFixed(2)), visibility: Number(((d.vis / (total * CTR[0])) * 100).toFixed(2)), is_me: matchesDomain(d.domain, t.domain, !!t.include_subdomains), is_competitor: j<string[]>(t.competitors, []).some((c) => matchesDomain(d.domain, c.split("|")[0], true)) }; }).sort((a, b) => b.visibility - a.visibility);
  return { snapshots: snaps, snapshot: snap, rows };
}

export function fluctuation(id: number) {
  const db = getDb();
  const snaps = snapshots(id).filter((s) => s.status === "done");
  const kws = trackerKeywords(id);
  const at = (daysAgo: number) => { const cutoff = new Date(Date.now() - daysAgo * 86400000).toISOString().replace("T", " ").slice(0, 19); return [...snaps].reverse().find((s) => s.created_at <= cutoff) ?? null; };
  const last = snaps[snaps.length - 1], first = snaps[0], d1 = at(1), d7 = at(7), d30 = at(30);
  const pos = (sid: number | undefined, kid: number) => (sid ? ((db.prepare("SELECT position FROM rank_results WHERE snapshot_id=? AND keyword_id=?").get(sid, kid) as { position: number | null } | undefined)?.position ?? null) : null);
  const diff = (a: number | null, b: number | null) => (a && b ? b - a : null);
  return kws.map((k) => { const cur = pos(last?.id, k.id); const start = pos(first?.id, k.id); const r = db.prepare("SELECT url, serp_features FROM rank_results WHERE snapshot_id=? AND keyword_id=?").get(last?.id ?? 0, k.id) as { url: string | null; serp_features: string } | undefined; return { id: k.id, keyword: k.keyword, start, current: cur, sf: j<string[]>(r?.serp_features ?? "[]", []).length, d1: diff(cur, pos(d1?.id, k.id)), d7: diff(cur, pos(d7?.id, k.id)), d30: diff(cur, pos(d30?.id, k.id)), lifetime: diff(cur, start), url: r?.url ?? null }; });
}

export function insights(id: number, window = 14) {
  const db = getDb();
  const snaps = snapshots(id).filter((s) => s.status === "done").slice(-window);
  const kws = trackerKeywords(id);
  const out: { keyword: string; id: number; type: string; detail: string }[] = [];
  for (const k of kws) {
    const series = snaps.map((s) => ((db.prepare("SELECT position, paa_cited FROM rank_results WHERE snapshot_id=? AND keyword_id=?").get(s.id, k.id) as { position: number | null; paa_cited: number } | undefined)));
    const ps = series.map((r) => r?.position ?? 101);
    if (ps.length >= 3) {
      const n = ps.length, xs = ps.map((_, i) => i); const mx = (n - 1) / 2, my = ps.reduce((a, b) => a + b, 0) / n;
      const slope = xs.reduce((s, x, i) => s + (x - mx) * (ps[i] - my), 0) / (xs.reduce((s, x) => s + (x - mx) ** 2, 0) || 1);
      if (slope <= -0.5) out.push({ keyword: k.keyword, id: k.id, type: "trending_up", detail: `Improving ${Math.abs(slope).toFixed(1)} positions per check over ${n} checks` });
      if (slope >= 0.5) out.push({ keyword: k.keyword, id: k.id, type: "trending_down", detail: `Dropping ${slope.toFixed(1)} positions per check over ${n} checks` });
      let flips = 0, pogo = 0;
      for (let i = 2; i < ps.length; i++) { if ((ps[i] - ps[i - 1]) * (ps[i - 1] - ps[i - 2]) < 0 && Math.abs(ps[i] - ps[i - 1]) >= 3) flips++; if (ps[i - 2] <= 100 && ps[i - 1] > 100 && ps[i] <= 100) pogo++; }
      if (flips >= Math.max(3, Math.floor(n / 3))) out.push({ keyword: k.keyword, id: k.id, type: "flickering", detail: `${flips} direction changes of 3+ positions` });
      if (pogo >= 1) out.push({ keyword: k.keyword, id: k.id, type: "pogo_sticking", detail: `Dropped out of top ${100} and came back ${pogo} time(s)` });
    }
    if (series.some((r) => r?.paa_cited)) out.push({ keyword: k.keyword, id: k.id, type: "paa_source", detail: "Your domain is cited in People Also Ask" });
  }
  return out;
}

export async function checkMetrics(id: number, keywordIds?: number[], source?: MetricsSource) {
  const t = getTracker(id)!;
  const kws = trackerKeywords(id).filter((k) => !keywordIds || keywordIds.includes(k.id));
  const src = source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
  const { map, cost } = await fetchKeywordMetrics(kws.map((k) => k.keyword), src, { location_code: t.location_code, language_code: t.language_code, tool: "rank-tracker" });
  const db = getDb();
  for (const k of kws) { const m = map.get(k.keyword); if (m) db.prepare("UPDATE rank_keywords SET volume=?, cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent) WHERE id=?").run(m.volume, m.cpc, m.kd, m.intent, k.id); }
  log("rank_tracker", id, `Keyword metrics (${src}) for ${kws.length} keywords, $${cost.toFixed(4)}`);
  return { cost, updated: kws.length };
}

export function exportCsv(id: number) {
  const ov = overview(id);
  const t = ov.tracker;
  return ov.rows.map((r) => ({ keyword: r.keyword, tags: r.tags.join(", "), position: r.position ?? "", previous_position: r.prev_position ?? "", difference: r.diff ?? "", start_position: r.start_position ?? "", url: r.url ?? "", volume: r.volume ?? "", cpc: r.cpc ?? "", kd: r.kd ?? "", intent: r.intent ?? "", serp_features: r.sf.join("|"), local_pack_position: r.local_pack ?? "", paa_appearance: r.paa ? "yes" : "", pixels_from_top: r.pixels ?? "", pixels_diff: r.pixels_diff ?? "", ...Object.fromEntries(Object.entries(r.competitors).map(([d, v]) => [`competitor_${d}`, v?.position ?? ""])), weight: r.weight, tracker: t.name }));
}
