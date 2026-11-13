import { handler, body } from "@/lib/api";
import { getDb, j } from "@/lib/db";
import { summarize } from "@/lib/tools/gmb-tracker";

export const GET = handler(async (req, { ws }) => {
  const db = getDb();
  const id = new URL(req.url).searchParams.get("id");
  if (id) {
    const g = db.prepare("SELECT * FROM gmb_groups WHERE id=?").get(Number(id)) as { id: number; name: string };
    const trackers = db.prepare("SELECT id, name, business_name, keywords, lat, lng FROM gmb_trackers WHERE group_id=?").all(Number(id)) as { id: number; name: string; business_name: string; keywords: string; lat: number; lng: number }[];
    const rows = trackers.map((t) => {
      const snaps = db.prepare("SELECT id, created_at FROM gmb_snapshots WHERE tracker_id=? AND status='done' ORDER BY created_at").all(t.id) as { id: number; created_at: string }[];
      const series = snaps.map((s) => ({ date: s.created_at.slice(0, 10), ...summarize(s.id) }));
      const last = series[series.length - 1], prev = series[series.length - 2];
      return { ...t, keywords: j<{ keyword: string }[]>(t.keywords, []).length, arp: last?.arp ?? null, solv: last?.solv ?? null, top3: last?.top3 ?? 0, points: last?.points ?? 0, prev_arp: prev?.arp ?? null, prev_solv: prev?.solv ?? null, series };
    });
    const agg = rows.filter((r) => r.arp != null);
    return { group: g, trackers: rows, summary: { locations: rows.length, avg_arp: agg.length ? Number((agg.reduce((s, r) => s + r.arp!, 0) / agg.length).toFixed(2)) : null, avg_solv: agg.length ? Number((agg.reduce((s, r) => s + r.solv!, 0) / agg.length).toFixed(1)) : null } };
  }
  return db.prepare("SELECT g.*, (SELECT COUNT(*) FROM gmb_trackers t WHERE t.group_id=g.id) locations FROM gmb_groups g WHERE workspace_id=? ORDER BY name").all(ws);
});
export const POST = handler(async (req, { ws }) => { const b = await body<{ name: string; tracker_ids?: number[] }>(req); const r = getDb().prepare("INSERT INTO gmb_groups (workspace_id, name) VALUES (?,?)").run(ws, b.name); for (const t of b.tracker_ids ?? []) getDb().prepare("UPDATE gmb_trackers SET group_id=? WHERE id=?").run(Number(r.lastInsertRowid), t); return { id: Number(r.lastInsertRowid) }; });
export const PATCH = handler(async (req) => { const b = await body<{ id: number; add?: number[]; remove?: number[]; name?: string }>(req); const db = getDb(); if (b.name) db.prepare("UPDATE gmb_groups SET name=? WHERE id=?").run(b.name, b.id); for (const t of b.add ?? []) db.prepare("UPDATE gmb_trackers SET group_id=? WHERE id=?").run(b.id, t); for (const t of b.remove ?? []) db.prepare("UPDATE gmb_trackers SET group_id=NULL WHERE id=?").run(t); return { ok: true }; });
export const DELETE = handler(async (req) => { const id = Number(new URL(req.url).searchParams.get("id")); getDb().prepare("UPDATE gmb_trackers SET group_id=NULL WHERE group_id=?").run(id); getDb().prepare("DELETE FROM gmb_groups WHERE id=?").run(id); return { ok: true }; });
