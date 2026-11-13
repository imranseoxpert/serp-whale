import { getDb, j, nowIso } from "../db";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { getSetting } from "../settings";

export type KeywordList = { id: number; workspace_id: number; name: string; location_code: number; location_name: string; language_code: string; created_at: string; count?: number };
export type SavedKeyword = { id: number; list_id: number; keyword: string; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; competition: number | null; trend: string | null; tags: string; source: string | null; updated_at: string };

export function lists(ws: number): KeywordList[] {
  return getDb().prepare("SELECT l.*, (SELECT COUNT(*) FROM keywords k WHERE k.list_id=l.id) count FROM keyword_lists l WHERE workspace_id=? ORDER BY name").all(ws) as KeywordList[];
}

export function createList(ws: number, name: string, location_code: number, location_name: string, language_code: string): number {
  return Number(getDb().prepare("INSERT INTO keyword_lists (workspace_id, name, location_code, location_name, language_code) VALUES (?,?,?,?,?)").run(ws, name, location_code, location_name, language_code).lastInsertRowid);
}

export type KwInput = { keyword: string; volume?: number | null; cpc?: number | null; kd?: number | null; intent?: string | null; competition?: number | null; trend?: unknown; tags?: string[]; source?: string | null };

/** Add keywords to a list; duplicates skipped. Returns {added, skipped}. */
export function addKeywords(listId: number, kws: KwInput[]): { added: number; skipped: number } {
  const db = getDb();
  const ins = db.prepare("INSERT OR IGNORE INTO keywords (list_id, keyword, volume, cpc, kd, intent, competition, trend, tags, source) VALUES (?,?,?,?,?,?,?,?,?,?)");
  let added = 0;
  const tx = db.transaction(() => {
    for (const k of kws) {
      const kw = k.keyword.trim().toLowerCase();
      if (!kw) continue;
      const r = ins.run(listId, kw, k.volume ?? null, k.cpc ?? null, k.kd ?? null, k.intent ?? null, k.competition ?? null, k.trend ? JSON.stringify(k.trend) : null, JSON.stringify(k.tags ?? []), k.source ?? null);
      if (r.changes) added++;
    }
  });
  tx();
  return { added, skipped: kws.length - added };
}

/** Map external metrics onto existing keywords (case-insensitive). External values override. */
export function mapKeywordData(listId: number, rows: KwInput[]): number {
  const db = getDb();
  let n = 0;
  const tx = db.transaction(() => {
    for (const r of rows) {
      const kw = r.keyword.trim().toLowerCase();
      const ex = db.prepare("SELECT id, tags FROM keywords WHERE list_id=? AND lower(keyword)=?").get(listId, kw) as { id: number; tags: string } | undefined;
      if (!ex) { addKeywords(listId, [r]); n++; continue; }
      const tags = Array.from(new Set([...j<string[]>(ex.tags, []), ...(r.tags ?? [])]));
      db.prepare("UPDATE keywords SET volume=COALESCE(?,volume), cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), tags=?, updated_at=? WHERE id=?").run(r.volume ?? null, r.cpc ?? null, r.kd ?? null, r.intent ?? null, JSON.stringify(tags), nowIso(), ex.id);
      n++;
    }
  });
  tx();
  return n;
}

export async function checkListMetrics(listId: number, ids: number[] | null, source?: MetricsSource): Promise<{ updated: number; cost: number }> {
  const db = getDb();
  const list = db.prepare("SELECT * FROM keyword_lists WHERE id=?").get(listId) as KeywordList;
  const rows = (ids?.length ? db.prepare(`SELECT id, keyword FROM keywords WHERE list_id=? AND id IN (${ids.map(() => "?").join(",")})`).all(listId, ...ids) : db.prepare("SELECT id, keyword FROM keywords WHERE list_id=?").all(listId)) as { id: number; keyword: string }[];
  const src = source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
  const { map, cost } = await fetchKeywordMetrics(rows.map((r) => r.keyword), src, { location_code: list.location_code, language_code: list.language_code, tool: "saved-keywords" });
  let updated = 0;
  const st = db.prepare("UPDATE keywords SET volume=?, cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), competition=COALESCE(?,competition), trend=COALESCE(?,trend), source=?, updated_at=? WHERE id=?");
  const tx = db.transaction(() => {
    for (const r of rows) {
      const m = map.get(r.keyword.toLowerCase());
      if (!m) continue;
      st.run(m.volume, m.cpc, m.kd, m.intent, m.competition, m.trend ? JSON.stringify(m.trend) : null, src, nowIso(), r.id);
      updated++;
    }
  });
  tx();
  return { updated, cost };
}
