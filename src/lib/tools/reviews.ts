import { getDb, j, nowIso, log } from "../db";
import { taskPost, registerTaskHandler, type StoredTask } from "../dataforseo";

export type Fetcher = { id: number; workspace_id: number; name: string; keyword: string | null; place_id: string | null; cid: string | null; address: string | null; location_code: number; language_code: string; initial_depth: number; subsequent_depth: number; track_disappearing: number; priority: number; schedule_days: number; last_run_at: string | null; created_at: string };

export function getFetcher(id: number) { return getDb().prepare("SELECT * FROM review_fetchers WHERE id=?").get(id) as Fetcher | undefined; }

export function createFetcher(ws: number, f: Partial<Fetcher>) {
  const r = getDb().prepare("INSERT INTO review_fetchers (workspace_id, name, keyword, place_id, cid, address, location_code, language_code, initial_depth, subsequent_depth, track_disappearing, priority, schedule_days) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(ws, f.name, f.keyword ?? null, f.place_id ?? null, f.cid ?? null, f.address ?? null, f.location_code ?? 2840, f.language_code ?? "en", f.initial_depth ?? 100, f.subsequent_depth ?? 0, f.track_disappearing ?? 0, f.priority ?? 1, f.schedule_days ?? 0);
  return Number(r.lastInsertRowid);
}

function nextDepth(f: Fetcher): { depth: number; full: boolean } {
  const db = getDb();
  const snaps = db.prepare("SELECT * FROM review_snapshots WHERE fetcher_id=? AND status='completed' ORDER BY id DESC").all(f.id) as { new_count: number; total_reviews: number | null }[];
  if (!snaps.length) return { depth: Math.min(4490, Math.max(10, f.initial_depth)), full: true };
  if (f.track_disappearing) return { depth: Math.min(4490, Math.ceil(((snaps[0].total_reviews ?? 100) + 10) / 10) * 10), full: true };
  if (f.subsequent_depth > 0) return { depth: f.subsequent_depth, full: false };
  if (snaps.length === 1) return { depth: Math.max(10, Math.ceil((Math.max(1, f.schedule_days || 7) * 3) / 10) * 10), full: false };
  return { depth: Math.max(10, Math.ceil((snaps[0].new_count * 2 + 10) / 10) * 10), full: false };
}

export async function runFetcher(id: number, type: "manual" | "scheduled" = "manual", mode: "queue" | "live" = "queue") {
  const f = getFetcher(id); if (!f) throw new Error("Fetcher not found");
  const db = getDb();
  if (db.prepare("SELECT id FROM review_snapshots WHERE fetcher_id=? AND status IN ('pending','processing')").get(id)) throw new Error("A fetch is already in progress");
  const { depth, full } = nextDepth(f);
  const sid = Number(db.prepare("INSERT INTO review_snapshots (fetcher_id, depth, status, type, full_list) VALUES (?,?,?,?,?)").run(id, depth, "pending", type, full ? 1 : 0).lastInsertRowid);
  const task: Record<string, unknown> = { depth, sort_by: "newest", location_code: f.location_code, language_code: f.language_code, priority: f.priority, tag: String(sid) };
  if (f.cid) task.cid = f.cid; else if (f.place_id) task.place_id = f.place_id; else task.keyword = f.keyword;
  void mode; // Google Reviews has no live endpoint at DataForSEO; priority 2 returns within about a minute
  const ids = await taskPost("business_reviews", [task], { tool: "reviews", ownerType: "reviews", ownerId: sid });
  if (!ids[0]) { db.prepare("UPDATE review_snapshots SET status='failed' WHERE id=?").run(sid); throw new Error("DataForSEO rejected the task"); }
  db.prepare("UPDATE review_snapshots SET status='processing', task_id=? WHERE id=?").run(ids[0], sid);
  return sid;
}

function importReviews(sid: number, result: Record<string, unknown> | null, cost: number) {
  const db = getDb();
  const snap = db.prepare("SELECT * FROM review_snapshots WHERE id=?").get(sid) as { fetcher_id: number; full_list: number } | undefined;
  if (!snap) return;
  const items = ((result?.items as Record<string, unknown>[]) ?? []).filter((i) => i.type === "google_reviews_search");
  const seenIds = new Set<string>(); let newCount = 0, dup = 0, reinstated = 0;
  const now = nowIso();
  for (const it of items) {
    const rid = String(it.review_id ?? it.review_url ?? `${it.profile_name}-${it.timestamp}`);
    seenIds.add(rid);
    const ex = db.prepare("SELECT id, status FROM reviews WHERE fetcher_id=? AND review_id=?").get(snap.fetcher_id, rid) as { id: number; status: string } | undefined;
    const imgs = ((it.images as { image_url?: string }[]) ?? []).map((x) => x.image_url).filter(Boolean);
    if (ex) { dup++; const st = ex.status === "missing" ? "reinstated" : "visible"; if (ex.status === "missing") reinstated++; db.prepare("UPDATE reviews SET last_snapshot_id=?, status=?, owner_response=?, rating=? WHERE id=?").run(sid, st, (it.owner_answer as string) ?? null, (it.rating as { value?: number })?.value ?? null, ex.id); }
    else { newCount++; db.prepare("INSERT INTO reviews (fetcher_id, review_id, first_snapshot_id, last_snapshot_id, reviewer, profile_url, profile_image, local_guide, reviews_count, rating, text, timestamp, owner_response, review_url, images, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(snap.fetcher_id, rid, sid, sid, (it.profile_name as string) ?? null, (it.profile_url as string) ?? null, (it.profile_image_url as string) ?? null, it.local_guide ? 1 : 0, (it.reviews_count as number) ?? null, (it.rating as { value?: number })?.value ?? null, (it.review_text as string) ?? null, (it.timestamp as string) ?? null, (it.owner_answer as string) ?? null, (it.review_url as string) ?? null, JSON.stringify(imgs), "new"); }
  }
  let missing = 0;
  const total = (result?.reviews_count as number) ?? null;
  if (snap.full_list && items.length > 0 && (total == null || items.length >= total - 1)) {
    const rows = db.prepare("SELECT id, review_id FROM reviews WHERE fetcher_id=? AND status IN ('new','visible','reinstated')").all(snap.fetcher_id) as { id: number; review_id: string }[];
    for (const r of rows) if (!seenIds.has(r.review_id)) { missing++; db.prepare("UPDATE reviews SET status='missing' WHERE id=?").run(r.id); }
  }
  db.prepare("UPDATE review_snapshots SET status='completed', found=?, new_count=?, duplicates=?, missing=?, reinstated=?, rating=?, total_reviews=? WHERE id=?").run(items.length, newCount, dup, missing, reinstated, (result?.rating as { value?: number })?.value ?? null, total, sid);
  db.prepare("UPDATE review_fetchers SET last_run_at=? WHERE id=?").run(now, snap.fetcher_id);
  log("reviews", snap.fetcher_id, `Snapshot #${sid}: ${items.length} found, ${newCount} new, ${missing} missing ($${cost.toFixed(4)})`);
  import("./automations").then((m) => m.fireTrigger("reviews_done", snap.fetcher_id, { snapshotId: sid, newCount })).catch(() => {});
}

registerTaskHandler("reviews", async (task: StoredTask, result) => {
  if (result) importReviews(task.owner_id!, result, task.cost);
  else getDb().prepare("UPDATE review_snapshots SET status='failed' WHERE id=?").run(task.owner_id!);
});

export async function runScheduled(id: number) { try { await runFetcher(id, "scheduled"); } catch (e) { log("reviews", id, `Scheduled fetch skipped: ${(e as Error).message}`, "warn"); } }

export function fetcherDetail(id: number) {
  const db = getDb();
  const f = getFetcher(id)!;
  const snapshots = db.prepare("SELECT * FROM review_snapshots WHERE fetcher_id=? ORDER BY id DESC").all(id);
  const reviews = (db.prepare("SELECT * FROM reviews WHERE fetcher_id=? ORDER BY timestamp DESC").all(id) as Record<string, unknown>[]).map((r) => ({ ...r, images: j<string[]>(r.images, []) }) as Record<string, unknown>);
  return { fetcher: f, snapshots, reviews, logs: db.prepare("SELECT * FROM run_logs WHERE owner_type='reviews' AND owner_id=? ORDER BY id DESC LIMIT 30").all(id) };
}
