import crypto from "node:crypto";
import { getDb, nowIso } from "./db";
import { getSetting } from "./settings";

export type DfsTask = { id: string; status_code: number; status_message: string; cost: number; result: unknown[] | null; data?: Record<string, unknown>; path?: string[] };
export type DfsResponse = { status_code: number; status_message: string; cost: number; tasks: DfsTask[] };

export class DfsError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

export function dfsConfigured() {
  return Boolean(getSetting("dfs_login") && getSetting("dfs_password"));
}

function baseUrl() {
  return getSetting("dfs_sandbox") === "1" ? "https://sandbox.dataforseo.com" : "https://api.dataforseo.com";
}

function authHeader() {
  const login = getSetting("dfs_login");
  const password = getSetting("dfs_password");
  if (!login || !password) throw new DfsError("DataForSEO credentials are not set. Add them in Settings → Data sources.", 0);
  return "Basic " + Buffer.from(`${login}:${password}`).toString("base64");
}

export type CallOpts = { tool?: string; cacheSec?: number; workspaceId?: number; method?: "GET" | "POST"; noThrow?: boolean };

function hashKey(path: string, body: unknown) {
  return "dfs:" + crypto.createHash("sha1").update(path + JSON.stringify(body ?? null)).digest("hex");
}

export function cacheGet<T>(key: string): T | null {
  const row = getDb().prepare("SELECT value, expires_at FROM cache WHERE key = ?").get(key) as { value: string; expires_at: number } | undefined;
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    getDb().prepare("DELETE FROM cache WHERE key = ?").run(key);
    return null;
  }
  return JSON.parse(row.value) as T;
}

export function cacheSet(key: string, value: unknown, ttlSec: number) {
  getDb().prepare("INSERT INTO cache (key, value, expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at").run(key, JSON.stringify(value), Date.now() + ttlSec * 1000);
}

export function logApi(args: { tool?: string; path: string; cost: number; status: number; durationMs: number; cached?: boolean; error?: string; workspaceId?: number }) {
  getDb().prepare("INSERT INTO api_log (workspace_id, tool, path, cost, status, duration_ms, cached, error) VALUES (?,?,?,?,?,?,?,?)").run(args.workspaceId ?? null, args.tool ?? null, args.path, args.cost, args.status, args.durationMs, args.cached ? 1 : 0, args.error ?? null);
}

/** Low-level call. `path` like "/v3/serp/google/organic/live/advanced". */
export async function dfs(path: string, body?: unknown, opts: CallOpts = {}): Promise<DfsResponse> {
  const method = opts.method ?? (body === undefined ? "GET" : "POST");
  const defaultCacheDays = Number(getSetting("dfs_cache_days", "0"));
  const cacheSec = opts.cacheSec ?? (defaultCacheDays > 0 && method === "POST" ? defaultCacheDays * 86400 : 0);
  const key = hashKey(path, body);
  if (cacheSec > 0) {
    const hit = cacheGet<DfsResponse>(key);
    if (hit) {
      logApi({ tool: opts.tool, path, cost: 0, status: 20000, durationMs: 0, cached: true, workspaceId: opts.workspaceId });
      return hit;
    }
  }
  const auth = authHeader();
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(baseUrl() + path, {
      method,
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify(body ?? []) : undefined,
      signal: AbortSignal.timeout(180000),
    });
  } catch (e) {
    logApi({ tool: opts.tool, path, cost: 0, status: 0, durationMs: Date.now() - t0, error: String(e), workspaceId: opts.workspaceId });
    throw new DfsError(`Network error calling DataForSEO: ${String(e)}`);
  }
  const text = await res.text();
  let json: DfsResponse;
  try {
    json = JSON.parse(text) as DfsResponse;
  } catch {
    logApi({ tool: opts.tool, path, cost: 0, status: res.status, durationMs: Date.now() - t0, error: text.slice(0, 300), workspaceId: opts.workspaceId });
    throw new DfsError(`DataForSEO returned HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
  }
  logApi({ tool: opts.tool, path, cost: json.cost ?? 0, status: json.status_code, durationMs: Date.now() - t0, error: json.status_code !== 20000 ? json.status_message : undefined, workspaceId: opts.workspaceId });
  if (json.status_code !== 20000 && !opts.noThrow) throw new DfsError(`${json.status_message} (${json.status_code})`, json.status_code);
  const taskErr = json.tasks?.find((t) => t.status_code !== 20000 && t.status_code !== 20100 && t.status_code !== 40602);
  if (taskErr && !opts.noThrow && json.tasks.length === 1) throw new DfsError(`${taskErr.status_message} (${taskErr.status_code})`, taskErr.status_code);
  if (cacheSec > 0 && json.tasks?.every((t) => t.status_code === 20000)) cacheSet(key, json, cacheSec);
  return json;
}

/** Convenience: POST one task, return its first result object (or null). */
export async function dfsOne<T = Record<string, unknown>>(path: string, task: Record<string, unknown>, opts: CallOpts = {}): Promise<{ result: T | null; cost: number; task: DfsTask }> {
  const r = await dfs(path, [task], opts);
  const t = r.tasks[0];
  return { result: ((t.result?.[0] as T) ?? null), cost: t.cost ?? 0, task: t };
}

/** POST one task and return the whole `result` array. */
export async function dfsResults<T = Record<string, unknown>>(path: string, task: Record<string, unknown>, opts: CallOpts = {}): Promise<{ results: T[]; cost: number; task: DfsTask }> {
  const r = await dfs(path, [task], opts);
  const t = r.tasks[0];
  return { results: ((t.result as T[]) ?? []), cost: t.cost ?? 0, task: t };
}

export async function getBalance(): Promise<{ balance: number; login: string } | null> {
  if (!dfsConfigured()) return null;
  const r = await dfs("/v3/appendix/user_data", undefined, { tool: "dashboard", cacheSec: 300 });
  const res = r.tasks?.[0]?.result?.[0] as { money?: { balance?: number }; login?: string } | undefined;
  return { balance: res?.money?.balance ?? 0, login: res?.login ?? "" };
}

/* ------------------------------------------------------------------ */
/* Queued (task_post) workflow + Task Monitor                            */
/* ------------------------------------------------------------------ */

export type TaskState = "preparing" | "submitting" | "waiting" | "needs_confirmation" | "ready" | "importing" | "imported" | "rejected" | "failed" | "expired";

export type StoredTask = { id: string; endpoint: string; collector: string; tool: string | null; owner_type: string | null; owner_id: number | null; keyword: string | null; state: TaskState; payload: string | null; result: string | null; error: string | null; cost: number; attempts: number; created_at: string; updated_at: string };

export const COLLECTORS: Record<string, { base: string; getPath: (id: string) => string }> = {
  organic_serp: { base: "/v3/serp/google/organic", getPath: (id) => `/v3/serp/google/organic/task_get/advanced/${id}` },
  google_maps: { base: "/v3/serp/google/maps", getPath: (id) => `/v3/serp/google/maps/task_get/advanced/${id}` },
  ai_mode: { base: "/v3/serp/google/ai_mode", getPath: (id) => `/v3/serp/google/ai_mode/task_get/advanced/${id}` },
  chat_gpt: { base: "/v3/ai_optimization/chat_gpt/llm_responses", getPath: (id) => `/v3/ai_optimization/chat_gpt/llm_responses/task_get/${id}` },
  business_reviews: { base: "/v3/business_data/google/reviews", getPath: (id) => `/v3/business_data/google/reviews/task_get/${id}` },
};

/** Post tasks to a queue endpoint; each task gets stored for the collector. Returns stored ids in input order (null for rejected). */
export async function taskPost(collector: keyof typeof COLLECTORS, tasks: Record<string, unknown>[], meta: { tool: string; ownerType: string; ownerId: number; keywordOf?: (t: Record<string, unknown>) => string }) {
  const db = getDb();
  const c = COLLECTORS[collector];
  const ids: (string | null)[] = [];
  for (let i = 0; i < tasks.length; i += 100) {
    const batch = tasks.slice(i, i + 100);
    const r = await dfs(`${c.base}/task_post`, batch, { tool: meta.tool, noThrow: true, cacheSec: 0 });
    for (let k = 0; k < batch.length; k++) {
      const t = r.tasks?.[k];
      const kw = meta.keywordOf ? meta.keywordOf(batch[k]) : String(batch[k].keyword ?? batch[k].user_prompt ?? "");
      if (!t || (t.status_code !== 20100 && t.status_code !== 20000)) {
        const fakeId = `rejected-${crypto.randomUUID()}`;
        db.prepare("INSERT INTO dfs_tasks (id, endpoint, collector, tool, owner_type, owner_id, keyword, state, payload, error, cost) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(fakeId, c.base, collector, meta.tool, meta.ownerType, meta.ownerId, kw, "rejected", JSON.stringify(batch[k]), t ? `${t.status_message} (${t.status_code})` : "no response", 0);
        ids.push(null);
        continue;
      }
      db.prepare("INSERT INTO dfs_tasks (id, endpoint, collector, tool, owner_type, owner_id, keyword, state, payload, cost) VALUES (?,?,?,?,?,?,?,?,?,?)").run(t.id, c.base, collector, meta.tool, meta.ownerType, meta.ownerId, kw, "waiting", JSON.stringify(batch[k]), t.cost ?? 0);
      ids.push(t.id);
    }
  }
  return ids;
}

type TaskHandler = (task: StoredTask, result: Record<string, unknown> | null) => Promise<void> | void;
const handlers: Record<string, TaskHandler> = {};
export function registerTaskHandler(ownerType: string, fn: TaskHandler) {
  handlers[ownerType] = fn;
}

/** Called by the scheduler: pull ready tasks from DataForSEO, store results, dispatch to owners. */
export async function collectTasks(): Promise<number> {
  const db = getDb();
  if (!dfsConfigured()) return 0;
  const waiting = db.prepare("SELECT collector, COUNT(*) c FROM dfs_tasks WHERE state IN ('waiting','needs_confirmation') GROUP BY collector").all() as { collector: string; c: number }[];
  let imported = 0;
  for (const w of waiting) {
    const c = COLLECTORS[w.collector];
    if (!c) continue;
    try {
      const ready = await dfs(`${c.base}/tasks_ready`, undefined, { tool: "task-monitor", cacheSec: 0, noThrow: true });
      const readyIds = new Set<string>();
      for (const t of ready.tasks ?? []) for (const r of (t.result as { id: string }[]) ?? []) readyIds.add(r.id);
      const mine = db.prepare("SELECT * FROM dfs_tasks WHERE collector = ? AND state IN ('waiting','needs_confirmation')").all(w.collector) as StoredTask[];
      // Stale tasks (>20 min) are polled directly even if not in tasks_ready (automatic recovery).
      const toFetch = mine.filter((t) => readyIds.has(t.id) || Date.now() - new Date(t.created_at + "Z").getTime() > 20 * 60 * 1000);
      for (const t of toFetch.slice(0, 200)) {
        try {
          db.prepare("UPDATE dfs_tasks SET attempts = attempts + 1, updated_at = ? WHERE id = ?").run(nowIso(), t.id);
          const r = await dfs(c.getPath(t.id), undefined, { tool: "task-monitor", cacheSec: 0, noThrow: true });
          const task = r.tasks?.[0];
          if (!task) continue;
          if (task.status_code === 20000) {
            const result = (task.result?.[0] as Record<string, unknown>) ?? null;
            db.prepare("UPDATE dfs_tasks SET state='ready', result=?, cost=?, updated_at=? WHERE id=?").run(JSON.stringify(result), task.cost ?? t.cost, nowIso(), t.id);
          } else if (task.status_code === 40401 || task.status_code === 40402 || task.status_code === 40100) {
            // in progress / not ready yet
            if (t.attempts > 300) db.prepare("UPDATE dfs_tasks SET state='expired', error=?, updated_at=? WHERE id=?").run(task.status_message, nowIso(), t.id);
          } else if (task.status_code >= 40000) {
            db.prepare("UPDATE dfs_tasks SET state='failed', error=?, updated_at=? WHERE id=?").run(`${task.status_message} (${task.status_code})`, nowIso(), t.id);
          }
        } catch (e) {
          db.prepare("UPDATE dfs_tasks SET error=?, updated_at=? WHERE id=?").run(String(e), nowIso(), t.id);
        }
      }
    } catch (e) {
      console.error("collectTasks", w.collector, e);
    }
  }
  // dispatch ready tasks to their owners
  const ready = db.prepare("SELECT * FROM dfs_tasks WHERE state IN ('ready','failed','expired') AND owner_type IS NOT NULL AND (result IS NOT NULL OR state <> 'ready')").all() as StoredTask[];
  for (const t of ready) {
    const h = handlers[t.owner_type!];
    if (!h) continue;
    try {
      db.prepare("UPDATE dfs_tasks SET state = CASE WHEN state='ready' THEN 'importing' ELSE state END WHERE id = ?").run(t.id);
      await h(t, t.result ? (JSON.parse(t.result) as Record<string, unknown>) : null);
      db.prepare("UPDATE dfs_tasks SET state='imported', owner_type=NULL, updated_at=? WHERE id=?").run(nowIso(), t.id);
      imported++;
    } catch (e) {
      db.prepare("UPDATE dfs_tasks SET error=?, updated_at=? WHERE id=?").run(String(e), nowIso(), t.id);
    }
  }
  // cleanup: imported tasks older than 7 days
  db.prepare("DELETE FROM dfs_tasks WHERE state='imported' AND created_at < datetime('now','-7 days')").run();
  return imported;
}

/* ------------------------------------------------------------------ */
/* Locations & languages                                                 */
/* ------------------------------------------------------------------ */

export async function ensureLocations(engine = "google") {
  const db = getDb();
  const c = db.prepare("SELECT COUNT(*) c FROM locations WHERE engine = ?").get(engine) as { c: number };
  if (c.c > 0) return;
  if (!dfsConfigured()) {
    // seed a small list so the UI works before credentials are configured
    const seed = [[2840, "United States", "Country", "US"], [2826, "United Kingdom", "Country", "GB"], [2124, "Canada", "Country", "CA"], [2036, "Australia", "Country", "AU"], [2276, "Germany", "Country", "DE"], [2250, "France", "Country", "FR"], [2724, "Spain", "Country", "ES"], [2380, "Italy", "Country", "IT"], [2528, "Netherlands", "Country", "NL"], [2356, "India", "Country", "IN"], [2050, "Bangladesh", "Country", "BD"], [2586, "Pakistan", "Country", "PK"], [2784, "United Arab Emirates", "Country", "AE"], [2702, "Singapore", "Country", "SG"], [2076, "Brazil", "Country", "BR"], [2484, "Mexico", "Country", "MX"], [2392, "Japan", "Country", "JP"], [2608, "Philippines", "Country", "PH"], [2566, "Nigeria", "Country", "NG"], [2710, "South Africa", "Country", "ZA"]];
    const ins = db.prepare("INSERT OR IGNORE INTO locations VALUES (?,?,?,?,?)");
    for (const s of seed) ins.run(engine, s[0], s[1], s[2], s[3]);
    const langs = [["en", "English"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["nl", "Dutch"], ["ja", "Japanese"], ["bn", "Bengali"], ["hi", "Hindi"], ["ar", "Arabic"], ["ru", "Russian"], ["zh-CN", "Chinese (Simplified)"]];
    const li = db.prepare("INSERT OR IGNORE INTO languages VALUES (?,?,?)");
    for (const l of langs) li.run(engine, l[0], l[1]);
    return;
  }
  const r = await dfs(`/v3/serp/${engine}/locations`, undefined, { tool: "locations", cacheSec: 0 });
  const rows = (r.tasks?.[0]?.result as { location_code: number; location_name: string; location_type: string; country_iso_code: string }[]) ?? [];
  const ins = db.prepare("INSERT OR REPLACE INTO locations VALUES (?,?,?,?,?)");
  const tx = db.transaction(() => {
    for (const l of rows) ins.run(engine, l.location_code, l.location_name, l.location_type, l.country_iso_code);
  });
  tx();
  const lr = await dfs(`/v3/serp/${engine}/languages`, undefined, { tool: "locations", cacheSec: 0 });
  const langs = (lr.tasks?.[0]?.result as { language_code: string; language_name: string }[]) ?? [];
  const li = db.prepare("INSERT OR REPLACE INTO languages VALUES (?,?,?)");
  const tx2 = db.transaction(() => {
    for (const l of langs) li.run(engine, l.language_code, l.language_name);
  });
  tx2();
}

export function searchLocations(q: string, engine = "google", limit = 25) {
  const db = getDb();
  if (!q) return db.prepare("SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine = ? AND location_type = 'Country' ORDER BY location_name LIMIT ?").all(engine, limit);
  return db.prepare("SELECT location_code, location_name, location_type, country_iso_code FROM locations WHERE engine = ? AND location_name LIKE ? ORDER BY CASE WHEN location_type='Country' THEN 0 ELSE 1 END, length(location_name) LIMIT ?").all(engine, `%${q}%`, limit);
}

export function listLanguages(engine = "google") {
  return getDb().prepare("SELECT language_code, language_name FROM languages WHERE engine = ? ORDER BY language_name").all(engine) as { language_code: string; language_name: string }[];
}

export function locationName(code: number) {
  const r = getDb().prepare("SELECT location_name FROM locations WHERE location_code = ? LIMIT 1").get(code) as { location_name: string } | undefined;
  return r?.location_name ?? String(code);
}
