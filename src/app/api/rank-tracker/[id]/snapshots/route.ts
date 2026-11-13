import { handler } from "@/lib/api";
import { deleteSnapshot } from "@/lib/tools/rank-tracker";
import { getDb, j } from "@/lib/db";

export const GET = handler(async (req, { params }) => {
  const u = new URL(req.url);
  const sid = Number(u.searchParams.get("snapshot"));
  const kid = u.searchParams.get("keyword");
  const db = getDb();
  if (kid) {
    const rows = db.prepare("SELECT r.*, s.created_at date FROM rank_results r JOIN rank_snapshots s ON s.id=r.snapshot_id WHERE s.tracker_id=? AND r.keyword_id=? ORDER BY s.created_at").all(Number(params.id), Number(kid)) as Record<string, unknown>[];
    return rows.map((r) => ({ ...r, serp_features: j(r.serp_features, []), competitors: j(r.competitors, {}), top_results: j(r.top_results, []) }));
  }
  const rows = db.prepare("SELECT r.*, k.keyword FROM rank_results r JOIN rank_keywords k ON k.id=r.keyword_id WHERE r.snapshot_id=?").all(sid) as Record<string, unknown>[];
  return rows.map((r) => ({ ...r, serp_features: j(r.serp_features, []), competitors: j(r.competitors, {}), top_results: j(r.top_results, []) }));
});
export const DELETE = handler(async (req) => { deleteSnapshot(Number(new URL(req.url).searchParams.get("snapshot"))); return { ok: true }; });
