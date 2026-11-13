import { handler, body } from "@/lib/api";
import { getDb, j } from "@/lib/db";
import { addKeywords, checkListMetrics, mapKeywordData, type KwInput, type SavedKeyword } from "@/lib/tools/keyword-lists";
import type { MetricsSource } from "@/lib/keyword-metrics";

export const GET = handler(async (_req, { params }) => {
  const id = Number(params.id);
  const list = getDb().prepare("SELECT * FROM keyword_lists WHERE id=?").get(id);
  if (!list) throw new Error("List not found");
  const rows = (getDb().prepare("SELECT * FROM keywords WHERE list_id=? ORDER BY keyword").all(id) as SavedKeyword[]).map((k) => ({ ...k, tags: j<string[]>(k.tags, []), trend: k.trend ? j(k.trend, null) : null }));
  return { list, keywords: rows };
});

export const POST = handler(async (req, { params }) => {
  const id = Number(params.id);
  const b = await body<{ action: "add" | "remove" | "tags" | "metrics" | "map"; keywords?: KwInput[]; ids?: number[]; add?: string[]; remove?: string[]; source?: MetricsSource; rows?: KwInput[] }>(req);
  const db = getDb();
  if (b.action === "add") return addKeywords(id, b.keywords ?? []);
  if (b.action === "remove") { for (const kid of b.ids ?? []) db.prepare("DELETE FROM keywords WHERE id=? AND list_id=?").run(kid, id); return { removed: b.ids?.length ?? 0 }; }
  if (b.action === "tags") {
    for (const kid of b.ids ?? []) {
      const row = db.prepare("SELECT tags FROM keywords WHERE id=?").get(kid) as { tags: string } | undefined;
      if (!row) continue;
      let tags = j<string[]>(row.tags, []);
      tags = Array.from(new Set([...tags, ...(b.add ?? [])])).filter((t) => !(b.remove ?? []).includes(t));
      db.prepare("UPDATE keywords SET tags=? WHERE id=?").run(JSON.stringify(tags), kid);
    }
    return { ok: true };
  }
  if (b.action === "metrics") return checkListMetrics(id, b.ids ?? null, b.source);
  if (b.action === "map") return { mapped: mapKeywordData(id, b.rows ?? []) };
  throw new Error("Unknown action");
});
