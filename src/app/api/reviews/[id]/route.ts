import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { fetcherDetail, runFetcher } from "@/lib/tools/reviews";
export const GET = handler(async (_req, { params }) => fetcherDetail(Number(params.id)));
export const POST = handler(async (req, { params }) => { const b = await body<{ mode?: "live" | "queue" }>(req); return { snapshot: await runFetcher(Number(params.id), "manual", b.mode ?? "queue") }; });
export const PATCH = handler(async (req, { params }) => { const b = await body<Record<string, unknown>>(req); const allowed = ["name", "initial_depth", "subsequent_depth", "track_disappearing", "priority", "schedule_days", "location_code", "language_code"]; const sets = allowed.filter((k) => k in b); if (sets.length) getDb().prepare(`UPDATE review_fetchers SET ${sets.map((k) => `${k}=?`).join(",")} WHERE id=?`).run(...sets.map((k) => b[k]), Number(params.id)); return { ok: true }; });
export const DELETE = handler(async (_req, { params }) => { const id = Number(params.id); const db = getDb(); db.prepare("DELETE FROM reviews WHERE fetcher_id=?").run(id); db.prepare("DELETE FROM review_snapshots WHERE fetcher_id=?").run(id); db.prepare("DELETE FROM review_fetchers WHERE id=?").run(id); return { ok: true }; });
