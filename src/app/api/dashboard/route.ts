import { handler } from "@/lib/api";
import { getDb } from "@/lib/db";
import { dfsConfigured, getBalance } from "@/lib/dataforseo";

export const GET = handler(async (_req, { ws }) => {
  const db = getDb();
  let balance: { balance: number; login: string } | null = null;
  let balanceError: string | null = null;
  if (dfsConfigured()) { try { balance = await getBalance(); } catch (e) { balanceError = (e as Error).message; } }
  const spend = db.prepare("SELECT date(created_at) d, SUM(cost) cost, COUNT(*) calls FROM api_log WHERE created_at >= datetime('now','-30 days') GROUP BY d ORDER BY d").all();
  const byTool = db.prepare("SELECT tool, SUM(cost) cost, COUNT(*) calls FROM api_log WHERE created_at >= datetime('now','-30 days') GROUP BY tool ORDER BY cost DESC LIMIT 15").all();
  const totals = db.prepare("SELECT SUM(cost) cost, COUNT(*) calls, SUM(cached) cached FROM api_log WHERE created_at >= datetime('now','-30 days')").get();
  const tasks = db.prepare("SELECT state, COUNT(*) c FROM dfs_tasks GROUP BY state").all() as { state: string; c: number }[];
  const recent = db.prepare("SELECT id, tool, name, status, progress, total, cost, created_at FROM reports WHERE workspace_id=? ORDER BY created_at DESC LIMIT 12").all(ws);
  const counts = {
    rank_trackers: (db.prepare("SELECT COUNT(*) c FROM rank_trackers WHERE workspace_id=?").get(ws) as { c: number }).c,
    gmb_trackers: (db.prepare("SELECT COUNT(*) c FROM gmb_trackers WHERE workspace_id=?").get(ws) as { c: number }).c,
    llm_trackers: (db.prepare("SELECT COUNT(*) c FROM llm_trackers WHERE workspace_id=?").get(ws) as { c: number }).c,
    keyword_lists: (db.prepare("SELECT COUNT(*) c FROM keyword_lists WHERE workspace_id=?").get(ws) as { c: number }).c,
    reports: (db.prepare("SELECT COUNT(*) c FROM reports WHERE workspace_id=?").get(ws) as { c: number }).c,
    gsc: (db.prepare("SELECT COUNT(*) c FROM gsc_properties WHERE workspace_id=?").get(ws) as { c: number }).c,
  };
  const needsAttention = tasks.filter((t) => ["failed", "rejected", "expired"].includes(t.state)).reduce((s, t) => s + t.c, 0);
  const waiting = tasks.filter((t) => ["waiting", "needs_confirmation"].includes(t.state)).reduce((s, t) => s + t.c, 0);
  return { balance, balanceError, spend, byTool, totals, tasks: { needsAttention, waiting, ready: tasks.find((t) => t.state === "ready")?.c ?? 0 }, recent, counts, configured: dfsConfigured() };
});
