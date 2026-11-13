import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

export type Row = Record<string, unknown>;

export const DATA_DIR = process.env.SEO_FORGE_DATA_DIR || path.join(process.cwd(), "data");
export const DB_PATH = path.join(DATA_DIR, "seo-forge.sqlite");

declare global {
  // eslint-disable-next-line no-var
  var __seoForgeDb: Database.Database | undefined;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspaces (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, logo TEXT, position INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS api_log (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER, tool TEXT, path TEXT, cost REAL DEFAULT 0, status INTEGER, duration_ms INTEGER, cached INTEGER DEFAULT 0, error TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_api_log_created ON api_log(created_at);
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS dfs_tasks (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, collector TEXT NOT NULL, tool TEXT, owner_type TEXT, owner_id INTEGER, keyword TEXT, state TEXT NOT NULL DEFAULT 'waiting', payload TEXT, result TEXT, error TEXT, cost REAL DEFAULT 0, attempts INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_dfs_tasks_state ON dfs_tasks(state);
CREATE TABLE IF NOT EXISTS locations (engine TEXT, location_code INTEGER, location_name TEXT, location_type TEXT, country_iso_code TEXT, PRIMARY KEY(engine, location_code));
CREATE INDEX IF NOT EXISTS idx_locations_name ON locations(engine, location_name);
CREATE TABLE IF NOT EXISTS languages (engine TEXT, language_code TEXT, language_name TEXT, PRIMARY KEY(engine, language_code));
CREATE TABLE IF NOT EXISTS keyword_lists (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, location_code INTEGER DEFAULT 2840, location_name TEXT DEFAULT 'United States', language_code TEXT DEFAULT 'en', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS keywords (id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER NOT NULL, keyword TEXT NOT NULL, volume INTEGER, cpc REAL, kd INTEGER, intent TEXT, competition REAL, trend TEXT, tags TEXT DEFAULT '[]', source TEXT, updated_at TEXT DEFAULT (datetime('now')), UNIQUE(list_id, keyword));
CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, tool TEXT NOT NULL, name TEXT NOT NULL, config TEXT DEFAULT '{}', status TEXT DEFAULT 'pending', progress INTEGER DEFAULT 0, total INTEGER DEFAULT 0, cost REAL DEFAULT 0, summary TEXT DEFAULT '{}', log TEXT DEFAULT '', tags TEXT DEFAULT '[]', error TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_reports_tool ON reports(workspace_id, tool);
CREATE TABLE IF NOT EXISTS report_items (id INTEGER PRIMARY KEY AUTOINCREMENT, report_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'row', key TEXT, data TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_report_items ON report_items(report_id, kind);
CREATE TABLE IF NOT EXISTS rank_trackers (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, domain TEXT NOT NULL, include_subdomains INTEGER DEFAULT 1, engine TEXT DEFAULT 'google', location_code INTEGER DEFAULT 2840, location_name TEXT DEFAULT 'United States', language_code TEXT DEFAULT 'en', device TEXT DEFAULT 'desktop', depth INTEGER DEFAULT 100, business_name TEXT, paa_depth INTEGER DEFAULT 0, track_pixels INTEGER DEFAULT 0, priority INTEGER DEFAULT 1, mode TEXT DEFAULT 'live', competitors TEXT DEFAULT '[]', schedule_days INTEGER DEFAULT 0, schedule_hour INTEGER DEFAULT 6, schedule_weekdays TEXT DEFAULT '[]', timezone TEXT DEFAULT 'UTC', last_run_at TEXT, tags TEXT DEFAULT '[]', ga4_property TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS rank_keywords (id INTEGER PRIMARY KEY AUTOINCREMENT, tracker_id INTEGER NOT NULL, keyword TEXT NOT NULL, tags TEXT DEFAULT '[]', weight INTEGER DEFAULT 100, volume INTEGER, cpc REAL, kd INTEGER, intent TEXT, enabled INTEGER DEFAULT 1, UNIQUE(tracker_id, keyword));
CREATE TABLE IF NOT EXISTS rank_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, tracker_id INTEGER NOT NULL, status TEXT DEFAULT 'running', cost REAL DEFAULT 0, total INTEGER DEFAULT 0, done INTEGER DEFAULT 0, type TEXT DEFAULT 'manual', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS rank_results (id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id INTEGER NOT NULL, keyword_id INTEGER NOT NULL, position INTEGER, url TEXT, title TEXT, local_pack_position INTEGER, pixels_top INTEGER, paa_cited INTEGER DEFAULT 0, poisoned INTEGER DEFAULT 0, serp_features TEXT DEFAULT '[]', competitors TEXT DEFAULT '{}', top_results TEXT DEFAULT '[]', created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_rank_results_snapshot ON rank_results(snapshot_id);
CREATE TABLE IF NOT EXISTS annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, date TEXT NOT NULL, text TEXT NOT NULL, type TEXT DEFAULT 'note');
CREATE TABLE IF NOT EXISTS gmb_trackers (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, business_name TEXT NOT NULL, place_id TEXT, cid TEXT, lat REAL NOT NULL, lng REAL NOT NULL, location_code INTEGER DEFAULT 2840, language_code TEXT DEFAULT 'en', grid TEXT NOT NULL DEFAULT '[]', grid_config TEXT DEFAULT '{}', keywords TEXT NOT NULL DEFAULT '[]', priority INTEGER DEFAULT 1, schedule_days INTEGER DEFAULT 0, schedule_hour INTEGER DEFAULT 6, timezone TEXT DEFAULT 'UTC', last_run_at TEXT, tags TEXT DEFAULT '[]', group_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS gmb_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, tracker_id INTEGER NOT NULL, status TEXT DEFAULT 'running', cost REAL DEFAULT 0, total INTEGER DEFAULT 0, done INTEGER DEFAULT 0, type TEXT DEFAULT 'manual', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS gmb_results (id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id INTEGER NOT NULL, keyword TEXT NOT NULL, point_index INTEGER NOT NULL, lat REAL, lng REAL, rank INTEGER, listings TEXT DEFAULT '[]');
CREATE INDEX IF NOT EXISTS idx_gmb_results_snapshot ON gmb_results(snapshot_id);
CREATE TABLE IF NOT EXISTS gmb_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS llm_trackers (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, brands TEXT NOT NULL DEFAULT '[]', competitors TEXT DEFAULT '[]', engines TEXT NOT NULL DEFAULT '[]', location_code INTEGER DEFAULT 2840, language_code TEXT DEFAULT 'en', terms TEXT NOT NULL DEFAULT '[]', model_name TEXT DEFAULT 'gpt-4.1-mini', schedule_days INTEGER DEFAULT 0, last_run_at TEXT, tags TEXT DEFAULT '[]', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS llm_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, tracker_id INTEGER NOT NULL, status TEXT DEFAULT 'running', cost REAL DEFAULT 0, total INTEGER DEFAULT 0, done INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS llm_results (id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id INTEGER NOT NULL, term TEXT NOT NULL, engine TEXT NOT NULL, answer TEXT, mentions TEXT DEFAULT '[]', citations TEXT DEFAULT '[]', sentiment REAL, model TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_llm_results_snapshot ON llm_results(snapshot_id);
CREATE TABLE IF NOT EXISTS service_accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, client_email TEXT, json TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS gsc_properties (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, site_url TEXT NOT NULL, service_account_id INTEGER, last_sync TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS gsc_rows (property_id INTEGER NOT NULL, date TEXT NOT NULL, query TEXT NOT NULL, page TEXT NOT NULL, country TEXT DEFAULT '', device TEXT DEFAULT '', clicks INTEGER, impressions INTEGER, ctr REAL, position REAL, PRIMARY KEY(property_id, date, query, page, country, device));
CREATE INDEX IF NOT EXISTS idx_gsc_rows_query ON gsc_rows(property_id, query);
CREATE INDEX IF NOT EXISTS idx_gsc_rows_page ON gsc_rows(property_id, page);
CREATE TABLE IF NOT EXISTS gsc_inspections (property_id INTEGER NOT NULL, url TEXT NOT NULL, verdict TEXT, coverage_state TEXT, indexing_state TEXT, last_crawl TEXT, robots TEXT, canonical_google TEXT, canonical_user TEXT, raw TEXT, checked_at TEXT, PRIMARY KEY(property_id, url));
CREATE TABLE IF NOT EXISTS gsc_trackers (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, property_id INTEGER NOT NULL, name TEXT NOT NULL, keywords TEXT NOT NULL DEFAULT '[]', country TEXT DEFAULT '', device TEXT DEFAULT '', tags TEXT DEFAULT '[]', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS seo_tests (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, property_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', start_date TEXT, end_date TEXT, status TEXT DEFAULT 'running', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS ga4_properties (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, property_id TEXT NOT NULL, name TEXT, service_account_id INTEGER, last_sync TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS ga4_rows (property_id INTEGER NOT NULL, date TEXT NOT NULL, landing_page TEXT NOT NULL, channel TEXT DEFAULT '', sessions INTEGER, users INTEGER, key_events REAL, revenue REAL, PRIMARY KEY(property_id, date, landing_page, channel));
CREATE TABLE IF NOT EXISTS review_fetchers (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, keyword TEXT, place_id TEXT, cid TEXT, address TEXT, location_code INTEGER DEFAULT 2840, language_code TEXT DEFAULT 'en', initial_depth INTEGER DEFAULT 100, subsequent_depth INTEGER DEFAULT 0, track_disappearing INTEGER DEFAULT 0, priority INTEGER DEFAULT 1, schedule_days INTEGER DEFAULT 0, last_run_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS review_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, fetcher_id INTEGER NOT NULL, depth INTEGER, found INTEGER DEFAULT 0, new_count INTEGER DEFAULT 0, duplicates INTEGER DEFAULT 0, missing INTEGER DEFAULT 0, reinstated INTEGER DEFAULT 0, rating REAL, total_reviews INTEGER, status TEXT DEFAULT 'pending', type TEXT DEFAULT 'manual', task_id TEXT, full_list INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, fetcher_id INTEGER NOT NULL, review_id TEXT NOT NULL, first_snapshot_id INTEGER, last_snapshot_id INTEGER, reviewer TEXT, profile_url TEXT, profile_image TEXT, local_guide INTEGER DEFAULT 0, reviews_count INTEGER, rating INTEGER, text TEXT, timestamp TEXT, owner_response TEXT, review_url TEXT, images TEXT DEFAULT '[]', status TEXT DEFAULT 'new', UNIQUE(fetcher_id, review_id));
CREATE TABLE IF NOT EXISTS automations (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL, trigger TEXT NOT NULL, target_id INTEGER, actions TEXT NOT NULL DEFAULT '[]', enabled INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS automation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, automation_id INTEGER NOT NULL, status TEXT, log TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS embeddings (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, namespace TEXT NOT NULL, text TEXT NOT NULL, vector BLOB NOT NULL, model TEXT, meta TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), UNIQUE(workspace_id, namespace, text));
CREATE TABLE IF NOT EXISTS shared_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE NOT NULL, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, password TEXT, title TEXT, logo TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS team_members (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL DEFAULT 'viewer', token TEXT UNIQUE NOT NULL, workspaces TEXT DEFAULT '[]', last_seen TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, member TEXT, action TEXT, detail TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY AUTOINCREMENT, destination TEXT, path TEXT, size INTEGER, status TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS indexing_log (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER, provider TEXT, url TEXT, type TEXT, status TEXT, response TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS run_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, level TEXT DEFAULT 'info', message TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_run_logs ON run_logs(owner_type, owner_id);
`;

export function getDb(): Database.Database {
  if (global.__seoForgeDb) return global.__seoForgeDb;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  const ws = db.prepare("SELECT COUNT(*) c FROM workspaces").get() as { c: number };
  if (ws.c === 0) db.prepare("INSERT INTO workspaces (name, position) VALUES ('Default', 0)").run();
  global.__seoForgeDb = db;
  return db;
}

export function nowIso() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function j<T = unknown>(s: unknown, fallback: T): T {
  if (typeof s !== "string") return (s as T) ?? fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function log(ownerType: string, ownerId: number, message: string, level: "info" | "warn" | "error" = "info") {
  getDb().prepare("INSERT INTO run_logs (owner_type, owner_id, level, message) VALUES (?,?,?,?)").run(ownerType, ownerId, level, message);
}
