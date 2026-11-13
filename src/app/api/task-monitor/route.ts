import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { collectTasks, COLLECTORS } from "@/lib/dataforseo";
export const GET = handler(async (req) => {
  const db = getDb(); const u = new URL(req.url);
  const counts = Object.fromEntries((db.prepare("SELECT state, COUNT(*) c FROM dfs_tasks GROUP BY state").all() as { state: string; c: number }[]).map((r) => [r.state, r.c]));
  const oldest = db.prepare("SELECT MIN(created_at) d FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation')").get() as { d: string | null };
  const recovery = (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation') AND created_at < datetime('now','-1 day')").get() as { c: number }).c;
  const attention = (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE state IN ('failed','rejected','expired') OR (state='ready' AND updated_at < datetime('now','-15 minutes'))").get() as { c: number }).c;
  const mode = u.searchParams.get("mode") ?? "attention";
  const tasks = db.prepare(`SELECT id, endpoint, collector, tool, owner_type, owner_id, keyword, state, error, cost, attempts, created_at, updated_at FROM dfs_tasks WHERE ${mode === "attention" ? "state IN ('failed','rejected','expired') OR (state='ready' AND updated_at < datetime('now','-15 minutes'))" : "state <> 'imported'"} ORDER BY created_at DESC LIMIT 500`).all();
  const collectors = Object.keys(COLLECTORS).map((c) => ({ collector: c, active: (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE collector=? AND state IN ('waiting','needs_confirmation','ready')").get(c) as { c: number }).c, imported: (db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE collector=? AND state='imported'").get(c) as { c: number }).c, last_check: (db.prepare("SELECT MAX(updated_at) d FROM dfs_tasks WHERE collector=?").get(c) as { d: string | null }).d }));
  const retired = db.prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE state='imported'").get();
  return { counts, oldest: oldest.d, recovery, attention, tasks, collectors, retired, logs: db.prepare("SELECT * FROM api_log WHERE tool='task-monitor' ORDER BY id DESC LIMIT 30").all() };
});
export const POST = handler(async (req) => { const b = await body<{ action: string }>(req); if (b.action === "collect") return { imported: await collectTasks() }; if (b.action === "export_retired") return getDb().prepare("SELECT * FROM dfs_tasks WHERE state='imported'").all(); throw new Error("Unknown action"); });
