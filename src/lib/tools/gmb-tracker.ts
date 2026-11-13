import { getDb, j, nowIso, log } from "../db";
import { dfsOne, taskPost, registerTaskHandler, type StoredTask } from "../dataforseo";
import { getSetting } from "../settings";
import { pMap } from "../util";
import type { Pt } from "../gmb-grid";

export type GmbTracker = { id: number; workspace_id: number; name: string; business_name: string; place_id: string | null; cid: string | null; lat: number; lng: number; location_code: number; language_code: string; grid: string; grid_config: string; keywords: string; priority: number; schedule_days: number; schedule_hour: number; timezone: string; last_run_at: string | null; tags: string; group_id: number | null; created_at: string };
export type Listing = { rank: number; title: string; cid: string | null; place_id: string | null; rating: number | null; reviews: number | null; lat: number | null; lng: number | null; category: string | null; address: string | null; url: string | null; phone: string | null; claimed?: boolean; hours?: unknown };

export function getGmb(id: number) { return getDb().prepare("SELECT * FROM gmb_trackers WHERE id=?").get(id) as GmbTracker | undefined; }

/** Search businesses: Google Places (New) if a key exists, else DataForSEO Google Maps SERP. */
export async function searchBusiness(q: string, loc: { location_code: number; language_code: string; lat?: number; lng?: number }) {
  const key = getSetting("google_places_key");
  if (key) {
    const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.primaryType" }, body: JSON.stringify({ textQuery: q, languageCode: loc.language_code, ...(loc.lat ? { locationBias: { circle: { center: { latitude: loc.lat, longitude: loc.lng }, radius: 20000 } } } : {}) }) });
    const jr = await r.json();
    if (!r.ok) throw new Error(jr.error?.message ?? "Places API error");
    return ((jr.places ?? []) as Record<string, unknown>[]).map((p) => ({ title: (p.displayName as { text: string })?.text, address: p.formattedAddress, place_id: p.id, cid: null, lat: (p.location as { latitude: number })?.latitude, lng: (p.location as { longitude: number })?.longitude, rating: p.rating ?? null, reviews: p.userRatingCount ?? null, category: p.primaryType ?? null, source: "places" }));
  }
  const { result } = await dfsOne("/v3/serp/google/maps/live/advanced", { keyword: q, location_code: loc.location_code, language_code: loc.language_code, depth: 20, ...(loc.lat ? { location_coordinate: `${loc.lat},${loc.lng},13z` } : {}) }, { tool: "gmb-tracker", cacheSec: 3600 });
  return (((result?.items as Record<string, unknown>[]) ?? []).filter((i) => i.type === "maps_search")).map((i) => ({ title: i.title, address: i.address, place_id: i.place_id, cid: i.cid, lat: i.latitude, lng: i.longitude, rating: (i.rating as { value?: number })?.value ?? null, reviews: (i.rating as { votes_count?: number })?.votes_count ?? null, category: i.category ?? null, source: "dataforseo" }));
}

/** Parse a Google Maps URL for coordinates / name (for service-area businesses). */
export function parseMapsUrl(url: string) {
  const m = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  const name = decodeURIComponent((url.match(/\/place\/([^/@]+)/)?.[1] ?? "").replace(/\+/g, " "));
  const cid = url.match(/[?&]cid=(\d+)/)?.[1] ?? null;
  return m ? { lat: Number(m[1]), lng: Number(m[2]), name, cid } : { lat: null, lng: null, name, cid };
}

export function createGmb(ws: number, t: Partial<GmbTracker> & { grid: Pt[]; keywords: string[]; grid_config?: Record<string, unknown> }) {
  const r = getDb().prepare("INSERT INTO gmb_trackers (workspace_id, name, business_name, place_id, cid, lat, lng, location_code, language_code, grid, grid_config, keywords, priority, schedule_days, schedule_hour, timezone, tags, group_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(ws, t.name || t.business_name, t.business_name, t.place_id ?? null, t.cid ?? null, t.lat, t.lng, t.location_code ?? 2840, t.language_code ?? "en", JSON.stringify(t.grid), JSON.stringify(t.grid_config ?? {}), JSON.stringify(t.keywords.map((k) => ({ keyword: k.trim().toLowerCase(), enabled: true })).filter((k) => k.keyword)), t.priority ?? 1, t.schedule_days ?? 0, t.schedule_hour ?? 6, t.timezone ?? "UTC", JSON.stringify(t.tags ?? []), t.group_id ?? null);
  return Number(r.lastInsertRowid);
}

export function updateGmb(id: number, patch: Record<string, unknown>) {
  const allowed = ["name", "business_name", "place_id", "cid", "lat", "lng", "location_code", "language_code", "grid", "grid_config", "keywords", "priority", "schedule_days", "schedule_hour", "timezone", "tags", "group_id"];
  const sets: string[] = []; const vals: unknown[] = [];
  for (const k of allowed) if (k in patch) { sets.push(`${k}=?`); vals.push(typeof patch[k] === "object" && patch[k] !== null ? JSON.stringify(patch[k]) : patch[k]); }
  if (!sets.length) return; vals.push(id);
  getDb().prepare(`UPDATE gmb_trackers SET ${sets.join(",")} WHERE id=?`).run(...vals);
}

export function deleteGmb(id: number) {
  const db = getDb();
  db.prepare("DELETE FROM gmb_results WHERE snapshot_id IN (SELECT id FROM gmb_snapshots WHERE tracker_id=?)").run(id);
  db.prepare("DELETE FROM gmb_snapshots WHERE tracker_id=?").run(id);
  db.prepare("DELETE FROM annotations WHERE owner_type='gmb_tracker' AND owner_id=?").run(id);
  db.prepare("DELETE FROM gmb_trackers WHERE id=?").run(id);
}

function matchBusiness(t: GmbTracker, listings: Listing[]) {
  const byId = listings.find((l) => (t.cid && l.cid === t.cid) || (t.place_id && l.place_id === t.place_id));
  if (byId) return byId.rank;
  const byName = listings.find((l) => l.title.toLowerCase() === t.business_name.toLowerCase());
  return byName ? byName.rank : null;
}

function listingsFrom(result: Record<string, unknown> | null): Listing[] {
  return (((result?.items as Record<string, unknown>[]) ?? []).filter((i) => i.type === "maps_search")).map((i) => ({ rank: Number(i.rank_group ?? i.rank_absolute), title: String(i.title ?? ""), cid: (i.cid as string) ?? null, place_id: (i.place_id as string) ?? null, rating: (i.rating as { value?: number })?.value ?? null, reviews: (i.rating as { votes_count?: number })?.votes_count ?? null, lat: (i.latitude as number) ?? null, lng: (i.longitude as number) ?? null, category: (i.category as string) ?? null, address: (i.address as string) ?? null, url: (i.url as string) ?? null, phone: (i.phone as string) ?? null, claimed: (i.is_claimed as boolean) ?? undefined, hours: (i.work_hours as Record<string, unknown>)?.timetable })).slice(0, 20);
}

function storeResult(sid: number, kw: string, idx: number, p: Pt, t: GmbTracker, listings: Listing[]) {
  getDb().prepare("INSERT INTO gmb_results (snapshot_id, keyword, point_index, lat, lng, rank, listings) VALUES (?,?,?,?,?,?,?)").run(sid, kw, idx, p.lat, p.lng, matchBusiness(t, listings), JSON.stringify(listings));
}

async function finish(sid: number) {
  const db = getDb();
  const s = db.prepare("SELECT * FROM gmb_snapshots WHERE id=?").get(sid) as { tracker_id: number; done: number; total: number; cost: number };
  db.prepare("UPDATE gmb_snapshots SET status='done' WHERE id=?").run(sid);
  db.prepare("UPDATE gmb_trackers SET last_run_at=? WHERE id=?").run(nowIso(), s.tracker_id);
  log("gmb_tracker", s.tracker_id, `Snapshot #${sid} finished (${s.done}/${s.total}, $${s.cost.toFixed(4)})`);
  try { (await import("./automations")).fireTrigger("gmb_tracker_done", s.tracker_id, { snapshotId: sid }); } catch {}
}

export async function runGmb(id: number, o: { type?: string; mode?: "live" | "queue" } = {}) {
  const db = getDb();
  const t = getGmb(id);
  if (!t) throw new Error("Tracker not found");
  if (db.prepare("SELECT id FROM gmb_snapshots WHERE tracker_id=? AND status='running'").get(id)) throw new Error("A run is already in progress");
  const grid = j<Pt[]>(t.grid, []).map((p, i) => ({ ...p, i })).filter((p) => p.enabled);
  const kws = j<{ keyword: string; enabled: boolean }[]>(t.keywords, []).filter((k) => k.enabled).map((k) => k.keyword);
  const jobs = kws.flatMap((kw) => grid.map((p) => ({ kw, p })));
  if (!jobs.length) throw new Error("No enabled keywords / grid points");
  const sid = Number(db.prepare("INSERT INTO gmb_snapshots (tracker_id, status, total, type) VALUES (?,?,?,?)").run(id, "running", jobs.length, o.type ?? "manual").lastInsertRowid);
  log("gmb_tracker", id, `Run started: ${kws.length} keywords × ${grid.length} points = ${jobs.length} requests`);
  const mode = o.mode ?? (t.priority === 0 ? "live" : "queue");
  const taskFor = (kw: string, p: Pt & { i: number }) => ({ keyword: kw, language_code: t.language_code, location_coordinate: `${p.lat},${p.lng},15z`, depth: 20, priority: t.priority || 1, tag: `${sid}:${p.i}:${kw}` });
  if (mode === "queue") {
    const ids = await taskPost("google_maps", jobs.map((jb) => taskFor(jb.kw, jb.p)), { tool: "gmb-tracker", ownerType: "gmb-tracker", ownerId: sid });
    const rejected = ids.filter((x) => !x).length;
    if (rejected) db.prepare("UPDATE gmb_snapshots SET total = total - ? WHERE id=?").run(rejected, sid);
    if (ids.length === rejected) await finish(sid);
    return sid;
  }
  (async () => {
    await pMap(jobs, async (jb) => {
      try {
        const { result, cost } = await dfsOne("/v3/serp/google/maps/live/advanced", taskFor(jb.kw, jb.p), { tool: "gmb-tracker", cacheSec: 0 });
        storeResult(sid, jb.kw, jb.p.i, jb.p, t, listingsFrom(result));
        db.prepare("UPDATE gmb_snapshots SET done=done+1, cost=cost+? WHERE id=?").run(cost, sid);
      } catch (e) { log("gmb_tracker", id, `${jb.kw} @${jb.p.lat},${jb.p.lng}: ${(e as Error).message}`, "error"); db.prepare("UPDATE gmb_snapshots SET done=done+1 WHERE id=?").run(sid); }
    }, 6);
    await finish(sid);
  })().catch((e) => log("gmb_tracker", id, String(e), "error"));
  return sid;
}

registerTaskHandler("gmb-tracker", async (task: StoredTask, result) => {
  const db = getDb();
  const sid = task.owner_id!;
  const snap = db.prepare("SELECT * FROM gmb_snapshots WHERE id=?").get(sid) as { tracker_id: number } | undefined;
  if (!snap) return;
  const t = getGmb(snap.tracker_id); if (!t) return;
  const tag = String(j<{ tag?: string }>(task.payload, {}).tag ?? "");
  const [, idxS, ...kwParts] = tag.split(":");
  const idx = Number(idxS); const kw = kwParts.join(":");
  const p = j<Pt[]>(t.grid, [])[idx];
  if (result && p) storeResult(sid, kw, idx, p, t, listingsFrom(result));
  db.prepare("UPDATE gmb_snapshots SET done=done+1, cost=cost+? WHERE id=?").run(task.cost ?? 0, sid);
  const pending = (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='gmb-tracker' AND owner_id=? AND id<>? AND state IN ('waiting','needs_confirmation','ready','importing')").get(sid, task.id) as { c: number }).c;
  if (pending === 0) await finish(sid);
});

export async function runScheduled(id: number) { try { await runGmb(id, { type: "scheduled" }); } catch (e) { log("gmb_tracker", id, `Scheduled run skipped: ${(e as Error).message}`, "warn"); } }

/* ---------------- analysis ---------------- */
export type SnapshotSummary = { id: number; created_at: string; status: string; cost: number; done: number; total: number; type: string; arp: number | null; atrp: number | null; solv: number | null; top3: number; top10: number; points: number; ranked: number };

export function summarize(sid: number, kw?: string): Omit<SnapshotSummary, "id" | "created_at" | "status" | "cost" | "done" | "total" | "type"> {
  const rows = (kw ? getDb().prepare("SELECT rank FROM gmb_results WHERE snapshot_id=? AND keyword=?").all(sid, kw) : getDb().prepare("SELECT rank FROM gmb_results WHERE snapshot_id=?").all(sid)) as { rank: number | null }[];
  const ranks = rows.map((r) => r.rank ?? 21);
  const ranked = rows.filter((r) => r.rank != null).map((r) => r.rank!);
  const top3 = ranks.filter((r) => r <= 3).length, top10 = ranks.filter((r) => r <= 10).length;
  return { arp: ranks.length ? Number((ranks.reduce((a, b) => a + b, 0) / ranks.length).toFixed(2)) : null, atrp: ranked.length ? Number((ranked.reduce((a, b) => a + b, 0) / ranked.length).toFixed(2)) : null, solv: ranks.length ? Number(((top3 / ranks.length) * 100).toFixed(1)) : null, top3, top10, points: ranks.length, ranked: ranked.length };
}

export function gmbOverview(id: number) {
  const db = getDb();
  const t = getGmb(id)!;
  const snaps = (db.prepare("SELECT * FROM gmb_snapshots WHERE tracker_id=? ORDER BY created_at").all(id) as SnapshotSummary[]).map((s) => ({ ...s, ...summarize(s.id) }));
  const kws = j<{ keyword: string; enabled: boolean }[]>(t.keywords, []);
  const last = [...snaps].reverse().find((s) => s.status === "done");
  const perKeyword = kws.map((k) => { const cur = last ? summarize(last.id, k.keyword) : null; const prevS = [...snaps].reverse().filter((s) => s.status === "done")[1]; const prev = prevS ? summarize(prevS.id, k.keyword) : null; return { ...k, ...cur, prev_arp: prev?.arp ?? null, latest_rank: cur?.arp ?? null }; });
  return { tracker: { ...t, grid: j(t.grid, []), grid_config: j(t.grid_config, {}), keywords: kws, tags: j(t.tags, []) }, snapshots: snaps, last, perKeyword, annotations: db.prepare("SELECT * FROM annotations WHERE owner_type='gmb_tracker' AND owner_id=? ORDER BY date").all(id), running: db.prepare("SELECT * FROM gmb_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1").get(id) ?? null, logs: db.prepare("SELECT * FROM run_logs WHERE owner_type='gmb_tracker' AND owner_id=? ORDER BY id DESC LIMIT 50").all(id) };
}

export function snapshotGrid(sid: number, kw: string) {
  const rows = getDb().prepare("SELECT point_index, lat, lng, rank, listings FROM gmb_results WHERE snapshot_id=? AND keyword=? ORDER BY point_index").all(sid, kw) as { point_index: number; lat: number; lng: number; rank: number | null; listings: string }[];
  return rows.map((r) => ({ ...r, listings: j<Listing[]>(r.listings, []) }));
}

export function snapshotCompetitors(sid: number, kw?: string) {
  const rows = (kw ? getDb().prepare("SELECT listings FROM gmb_results WHERE snapshot_id=? AND keyword=?").all(sid, kw) : getDb().prepare("SELECT listings FROM gmb_results WHERE snapshot_id=?").all(sid)) as { listings: string }[];
  const m = new Map<string, { key: string; title: string; cid: string | null; place_id: string | null; rating: number | null; reviews: number | null; category: string | null; address: string | null; lat: number | null; lng: number | null; appearances: number; rankSum: number; top3: number; hours?: unknown; claimed?: boolean }>();
  for (const r of rows) for (const l of j<Listing[]>(r.listings, [])) { const key = l.cid ?? l.place_id ?? l.title; const x = m.get(key) ?? { key, title: l.title, cid: l.cid, place_id: l.place_id, rating: l.rating, reviews: l.reviews, category: l.category, address: l.address, lat: l.lat, lng: l.lng, appearances: 0, rankSum: 0, top3: 0, hours: l.hours, claimed: l.claimed }; x.appearances++; x.rankSum += l.rank; if (l.rank <= 3) x.top3++; m.set(key, x); }
  const total = rows.length || 1;
  return Array.from(m.values()).map((x) => ({ ...x, avg_rank: Number((x.rankSum / x.appearances).toFixed(2)), coverage: Number(((x.appearances / total) * 100).toFixed(1)), solv: Number(((x.top3 / total) * 100).toFixed(1)) })).sort((a, b) => b.solv - a.solv || a.avg_rank - b.avg_rank);
}
