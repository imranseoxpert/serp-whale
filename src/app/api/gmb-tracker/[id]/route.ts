import { handler, body } from "@/lib/api";
import { gmbOverview, updateGmb, deleteGmb, runGmb, snapshotGrid, snapshotCompetitors } from "@/lib/tools/gmb-tracker";
import { getDb } from "@/lib/db";

export const GET = handler(async (req, { params }) => {
  const u = new URL(req.url); const id = Number(params.id);
  const view = u.searchParams.get("view");
  if (view === "grid") return snapshotGrid(Number(u.searchParams.get("snapshot")), u.searchParams.get("keyword") ?? "");
  if (view === "competitors") return snapshotCompetitors(Number(u.searchParams.get("snapshot")), u.searchParams.get("keyword") || undefined);
  return gmbOverview(id);
});
export const POST = handler(async (req, { params }) => { const b = await body<{ mode?: "live" | "queue" }>(req); return { snapshot: await runGmb(Number(params.id), { mode: b.mode }) }; });
export const PATCH = handler(async (req, { params }) => { updateGmb(Number(params.id), await body(req)); return { ok: true }; });
export const DELETE = handler(async (req, { params }) => {
  const sid = new URL(req.url).searchParams.get("snapshot");
  if (sid) { getDb().prepare("DELETE FROM gmb_results WHERE snapshot_id=?").run(Number(sid)); getDb().prepare("DELETE FROM gmb_snapshots WHERE id=?").run(Number(sid)); return { ok: true }; }
  deleteGmb(Number(params.id)); return { ok: true };
});
