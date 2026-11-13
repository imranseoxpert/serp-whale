import { getDb } from "./db";
import { collectTasks } from "./dataforseo";
import "./tools/index";

declare global {
  // eslint-disable-next-line no-var
  var __seoForgeScheduler: NodeJS.Timeout | undefined;
  // eslint-disable-next-line no-var
  var __seoForgeTickRunning: boolean | undefined;
}

export type DueCheck = { table: string; ownerType: string; run: (id: number) => Promise<void> };

async function tick() {
  if (global.__seoForgeTickRunning) return;
  global.__seoForgeTickRunning = true;
  try {
    const db = getDb();
    // 1. Collect queued DataForSEO tasks and import them.
    try { await collectTasks(); } catch (e) { console.error("collect", e); }
    // 2. Scheduled trackers.
    const now = new Date();
    const hour = now.getUTCHours();
    const dueSql = (table: string) => `SELECT id FROM ${table} WHERE schedule_days > 0 AND (last_run_at IS NULL OR last_run_at <= datetime('now', '-' || schedule_days || ' days', '+1 hours'))`;
    const run = async (table: string, mod: () => Promise<{ runScheduled: (id: number) => Promise<void> }>) => {
      const rows = db.prepare(dueSql(table)).all() as { id: number; schedule_hour?: number }[];
      for (const r of rows) {
        const sh = (db.prepare(`SELECT schedule_hour FROM ${table} WHERE id = ?`).get(r.id) as { schedule_hour?: number } | undefined)?.schedule_hour;
        if (typeof sh === "number" && sh !== hour) continue;
        try { (await mod()).runScheduled(r.id); } catch (e) { console.error(table, r.id, e); }
      }
    };
    await run("rank_trackers", () => import("./tools/rank-tracker"));
    await run("gmb_trackers", () => import("./tools/gmb-tracker"));
    await run("llm_trackers", () => import("./tools/llm-tracker"));
    await run("review_fetchers", () => import("./tools/reviews"));
    try { (await import("./tools/gsc")).syncDueProperties(); } catch (e) { console.error("gsc", e); }
    try { (await import("./tools/backups")).runScheduledBackup(); } catch (e) { console.error("backup", e); }
  } finally {
    global.__seoForgeTickRunning = false;
  }
}

export function startScheduler() {
  if (global.__seoForgeScheduler) return;
  global.__seoForgeScheduler = setInterval(() => { tick().catch(console.error); }, 60_000);
  setTimeout(() => tick().catch(console.error), 5_000);
}
