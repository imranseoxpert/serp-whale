import { handler, body } from "@/lib/api";
import { overview, updateTracker, deleteTracker, cloneTracker } from "@/lib/tools/rank-tracker";
import { getDb } from "@/lib/db";

export const GET = handler(async (req, { params }) => {
  const u = new URL(req.url);
  const o = overview(Number(params.id), { from: u.searchParams.get("from") ?? undefined, to: u.searchParams.get("to") ?? undefined });
  const logs = getDb().prepare("SELECT * FROM run_logs WHERE owner_type='rank_tracker' AND owner_id=? ORDER BY id DESC LIMIT 100").all(Number(params.id));
  return { ...o, logs };
});
export const PATCH = handler(async (req, { params }) => {
  const b = await body<Record<string, unknown> & { clone?: boolean; name?: string }>(req);
  if (b.clone) return { id: cloneTracker(Number(params.id), b.name) };
  updateTracker(Number(params.id), b);
  return { ok: true };
});
export const DELETE = handler(async (_req, { params }) => { deleteTracker(Number(params.id)); return { ok: true }; });
