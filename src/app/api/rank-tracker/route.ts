import { handler, body } from "@/lib/api";
import { getDb, j } from "@/lib/db";
import { createTracker, type Tracker } from "@/lib/tools/rank-tracker";

export const GET = handler(async (_req, { ws }) => {
  const db = getDb();
  const rows = db.prepare("SELECT t.*, (SELECT COUNT(*) FROM rank_keywords k WHERE k.tracker_id=t.id) keywords, (SELECT COUNT(*) FROM rank_snapshots s WHERE s.tracker_id=t.id AND s.status='done') runs, (SELECT status FROM rank_snapshots s WHERE s.tracker_id=t.id ORDER BY id DESC LIMIT 1) last_status, (SELECT done || '/' || total FROM rank_snapshots s WHERE s.tracker_id=t.id AND status='running' ORDER BY id DESC LIMIT 1) progress FROM rank_trackers t WHERE workspace_id=? ORDER BY created_at DESC").all(ws) as (Tracker & { keywords: number; runs: number })[];
  return rows.map((t) => {
    const last = db.prepare("SELECT id FROM rank_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1").get(t.id) as { id: number } | undefined;
    const avg = last ? (db.prepare("SELECT AVG(COALESCE(position,101)) a, SUM(CASE WHEN position<=10 THEN 1 ELSE 0 END) top10 FROM rank_results WHERE snapshot_id=?").get(last.id) as { a: number; top10: number }) : null;
    return { ...t, tags: j(t.tags, []), competitors: j(t.competitors, []), avg_position: avg?.a ? Number(avg.a.toFixed(1)) : null, top10: avg?.top10 ?? 0 };
  });
});

export const POST = handler(async (req, { ws }) => {
  const b = await body<Partial<Tracker> & { keywords?: string[]; competitors?: string[] | string }>(req);
  if (!b.domain) throw new Error("Domain required");
  const id = createTracker(ws, { ...b, competitors: JSON.stringify(Array.isArray(b.competitors) ? b.competitors : []), schedule_weekdays: JSON.stringify(b.schedule_weekdays ?? []), tags: JSON.stringify(b.tags ?? []) } as Partial<Tracker> & { keywords?: string[] });
  return { id };
});
