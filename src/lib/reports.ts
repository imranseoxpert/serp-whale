import { getDb, j, nowIso } from "./db";

export type Report = { id: number; workspace_id: number; tool: string; name: string; config: string; status: "pending" | "running" | "done" | "error" | "cancelled"; progress: number; total: number; cost: number; summary: string; log: string; tags: string; error: string | null; created_at: string; updated_at: string };

declare global {
  // eslint-disable-next-line no-var
  var __seoForgeJobs: Map<number, { cancel: boolean }> | undefined;
}
const jobs = (global.__seoForgeJobs ??= new Map());

export function createReport(ws: number, tool: string, name: string, config: Record<string, unknown>, total = 0): number {
  const r = getDb().prepare("INSERT INTO reports (workspace_id, tool, name, config, status, total) VALUES (?,?,?,?,'pending',?)").run(ws, tool, name, JSON.stringify(config), total);
  return Number(r.lastInsertRowid);
}

export function getReport(id: number): Report | undefined {
  return getDb().prepare("SELECT * FROM reports WHERE id=?").get(id) as Report | undefined;
}

export function listReports(ws: number, tool: string): Report[] {
  return getDb().prepare("SELECT * FROM reports WHERE workspace_id=? AND tool=? ORDER BY created_at DESC").all(ws, tool) as Report[];
}

export function updateReport(id: number, patch: Partial<{ status: Report["status"]; progress: number; total: number; cost: number; summary: Record<string, unknown>; error: string | null; name: string; tags: string[]; config: Record<string, unknown> }>) {
  const sets: string[] = ["updated_at = ?"];
  const vals: unknown[] = [nowIso()];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k} = ?`);
    vals.push(typeof v === "object" && v !== null ? JSON.stringify(v) : v);
  }
  vals.push(id);
  getDb().prepare(`UPDATE reports SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
}

export function addCost(id: number, cost: number) {
  if (cost) getDb().prepare("UPDATE reports SET cost = cost + ? WHERE id = ?").run(cost, id);
}

export function appendLog(id: number, line: string) {
  getDb().prepare("UPDATE reports SET log = substr(log || ? , -20000) WHERE id = ?").run(`[${nowIso().slice(11)}] ${line}\n`, id);
}

export function addItems(reportId: number, kind: string, items: { key?: string | null; data: Record<string, unknown> }[]) {
  const db = getDb();
  const st = db.prepare("INSERT INTO report_items (report_id, kind, key, data) VALUES (?,?,?,?)");
  const tx = db.transaction(() => { for (const it of items) st.run(reportId, kind, it.key ?? null, JSON.stringify(it.data)); });
  tx();
}

export function upsertItem(reportId: number, kind: string, key: string, data: Record<string, unknown>) {
  const db = getDb();
  const ex = db.prepare("SELECT id FROM report_items WHERE report_id=? AND kind=? AND key=?").get(reportId, kind, key) as { id: number } | undefined;
  if (ex) db.prepare("UPDATE report_items SET data=? WHERE id=?").run(JSON.stringify(data), ex.id);
  else db.prepare("INSERT INTO report_items (report_id, kind, key, data) VALUES (?,?,?,?)").run(reportId, kind, key, JSON.stringify(data));
}

export function getItems<T = Record<string, unknown>>(reportId: number, kind?: string): (T & { _id: number; _key: string | null })[] {
  const rows = kind
    ? (getDb().prepare("SELECT id, key, data FROM report_items WHERE report_id=? AND kind=? ORDER BY id").all(reportId, kind) as { id: number; key: string | null; data: string }[])
    : (getDb().prepare("SELECT id, key, data FROM report_items WHERE report_id=? ORDER BY id").all(reportId) as { id: number; key: string | null; data: string }[]);
  return rows.map((r) => ({ ...(j<T>(r.data, {} as T)), _id: r.id, _key: r.key }));
}

export function deleteItems(reportId: number, kind?: string) {
  if (kind) getDb().prepare("DELETE FROM report_items WHERE report_id=? AND kind=?").run(reportId, kind);
  else getDb().prepare("DELETE FROM report_items WHERE report_id=?").run(reportId);
}

export function deleteReport(id: number) {
  getDb().prepare("DELETE FROM report_items WHERE report_id=?").run(id);
  getDb().prepare("DELETE FROM reports WHERE id=?").run(id);
  getDb().prepare("DELETE FROM dfs_tasks WHERE owner_type LIKE 'report:%' AND owner_id=?").run(id);
}

export function isCancelled(id: number) {
  return jobs.get(id)?.cancel === true;
}

export function cancelReport(id: number) {
  const job = jobs.get(id);
  if (job) job.cancel = true;
  else updateReport(id, { status: "cancelled" });
}

export type JobCtx = { id: number; ws: number; config: Record<string, unknown>; log: (s: string) => void; progress: (done: number, total?: number) => void; cost: (c: number) => void; cancelled: () => boolean };

/** Run a report job in the background (fire and forget). */
export function runJob(id: number, fn: (ctx: JobCtx) => Promise<Record<string, unknown> | void>) {
  const report = getReport(id);
  if (!report) return;
  jobs.set(id, { cancel: false });
  updateReport(id, { status: "running", error: null });
  const ctx: JobCtx = {
    id, ws: report.workspace_id, config: j(report.config, {}),
    log: (s) => appendLog(id, s),
    progress: (done, total) => updateReport(id, total !== undefined ? { progress: done, total } : { progress: done }),
    cost: (c) => addCost(id, c),
    cancelled: () => isCancelled(id),
  };
  (async () => {
    try {
      const summary = await fn(ctx);
      if (isCancelled(id)) { updateReport(id, { status: "cancelled" }); appendLog(id, "Cancelled."); }
      else { updateReport(id, { status: "done", summary: summary ?? {} }); appendLog(id, "Done."); }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "__queue__") { jobs.delete(id); return; } // handed off to the DataForSEO task queue
      updateReport(id, { status: "error", error: msg });
      appendLog(id, "Error: " + msg);
    } finally {
      jobs.delete(id);
      try { (await import("./tools/automations")).fireTrigger("report_done", id); } catch {}
    }
  })();
}
