import { handler, body, num } from "@/lib/api";
import { getDb, j } from "@/lib/db";
import { createGmb, summarize, type GmbTracker } from "@/lib/tools/gmb-tracker";
import type { Pt } from "@/lib/gmb-grid";

export const GET = handler(async (_req, { ws }) => {
  const db = getDb();
  return (db.prepare("SELECT t.*, (SELECT COUNT(*) FROM gmb_snapshots s WHERE s.tracker_id=t.id AND status='done') runs, (SELECT status FROM gmb_snapshots s WHERE s.tracker_id=t.id ORDER BY id DESC LIMIT 1) last_status, (SELECT done||'/'||total FROM gmb_snapshots s WHERE s.tracker_id=t.id AND status='running' ORDER BY id DESC LIMIT 1) progress FROM gmb_trackers t WHERE workspace_id=? ORDER BY created_at DESC").all(ws) as (GmbTracker & { runs: number })[]).map((t) => {
    const last = db.prepare("SELECT id FROM gmb_snapshots WHERE tracker_id=? AND status='done' ORDER BY id DESC LIMIT 1").get(t.id) as { id: number } | undefined;
    const s = last ? summarize(last.id) : null;
    return { ...t, keywords: j(t.keywords, []), grid: j<Pt[]>(t.grid, []).filter((p) => p.enabled).length, tags: j(t.tags, []), arp: s?.arp ?? null, solv: s?.solv ?? null };
  });
});

export const POST = handler(async (req, { ws }) => {
  const b = await body<Record<string, unknown> & { grid: Pt[]; keywords: string[]; business_name: string; lat: number; lng: number }>(req);
  if (!b.business_name || !b.lat || !b.lng) throw new Error("Business and coordinates required");
  if (!b.grid?.length) throw new Error("Grid is empty");
  return { id: createGmb(ws, { ...b, location_code: num(b.location_code, 2840), lat: Number(b.lat), lng: Number(b.lng), priority: num(b.priority, 1) } as Parameters<typeof createGmb>[1]) };
});
