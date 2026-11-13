import { handler, body } from "@/lib/api";
import { getDb, j } from "@/lib/db";
import { addKeywords, checkMetrics } from "@/lib/tools/rank-tracker";
import type { MetricsSource } from "@/lib/keyword-metrics";

export const POST = handler(async (req, { params }) => {
  const id = Number(params.id);
  const db = getDb();
  const b = await body<{ action: string; keywords?: string[]; ids?: number[]; add?: string[]; remove?: string[]; weight?: number; enabled?: boolean; source?: MetricsSource; rows?: { keyword: string; volume?: number | null; cpc?: number | null; kd?: number | null; intent?: string | null; tags?: string[]; weight?: number | null }[] }>(req);
  switch (b.action) {
    case "add": return { added: addKeywords(id, b.keywords ?? [], b.add ?? []) };
    case "remove": for (const k of b.ids ?? []) { db.prepare("DELETE FROM rank_results WHERE keyword_id=?").run(k); db.prepare("DELETE FROM rank_keywords WHERE id=? AND tracker_id=?").run(k, id); } return { ok: true };
    case "remove_by_text": { const kws = (b.keywords ?? []).map((k) => k.trim().toLowerCase()); let n = 0; for (const k of kws) { const row = db.prepare("SELECT id FROM rank_keywords WHERE tracker_id=? AND keyword=?").get(id, k) as { id: number } | undefined; if (row) { db.prepare("DELETE FROM rank_results WHERE keyword_id=?").run(row.id); db.prepare("DELETE FROM rank_keywords WHERE id=?").run(row.id); n++; } } return { removed: n }; }
    case "tags": for (const k of b.ids ?? []) { const row = db.prepare("SELECT tags FROM rank_keywords WHERE id=?").get(k) as { tags: string } | undefined; if (!row) continue; const tags = Array.from(new Set([...j<string[]>(row.tags, []), ...(b.add ?? [])])).filter((t) => !(b.remove ?? []).includes(t)); db.prepare("UPDATE rank_keywords SET tags=? WHERE id=?").run(JSON.stringify(tags), k); } return { ok: true };
    case "weight": for (const k of b.ids ?? []) db.prepare("UPDATE rank_keywords SET weight=? WHERE id=?").run(Math.max(0, Math.min(1000, b.weight ?? 100)), k); return { ok: true };
    case "enable": for (const k of b.ids ?? []) db.prepare("UPDATE rank_keywords SET enabled=? WHERE id=?").run(b.enabled ? 1 : 0, k); return { ok: true };
    case "metrics": return checkMetrics(id, b.ids, b.source);
    case "map": { let n = 0; for (const r of b.rows ?? []) { const row = db.prepare("SELECT id, tags FROM rank_keywords WHERE tracker_id=? AND lower(keyword)=?").get(id, r.keyword.trim().toLowerCase()) as { id: number; tags: string } | undefined; if (!row) continue; const tags = Array.from(new Set([...j<string[]>(row.tags, []), ...(r.tags ?? [])])); db.prepare("UPDATE rank_keywords SET volume=COALESCE(?,volume), cpc=COALESCE(?,cpc), kd=COALESCE(?,kd), intent=COALESCE(?,intent), weight=COALESCE(?,weight), tags=? WHERE id=?").run(r.volume ?? null, r.cpc ?? null, r.kd ?? null, r.intent ?? null, r.weight ?? null, JSON.stringify(tags), row.id); n++; } return { mapped: n }; }
  }
  throw new Error("Unknown action");
});
