import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { listWorkspaces } from "@/lib/workspace";

export const GET = handler(async () => listWorkspaces());

export const POST = handler(async (req) => {
  const b = await body<{ name: string; logo?: string }>(req);
  if (!b.name?.trim()) throw new Error("Name required");
  const max = getDb().prepare("SELECT COALESCE(MAX(position),0) m FROM workspaces").get() as { m: number };
  const r = getDb().prepare("INSERT INTO workspaces (name, logo, position) VALUES (?,?,?)").run(b.name.trim(), b.logo ?? null, max.m + 1);
  return { id: Number(r.lastInsertRowid) };
});

export const PUT = handler(async (req) => {
  const b = await body<{ id: number; name?: string; logo?: string; order?: number[] }>(req);
  const db = getDb();
  if (b.order) b.order.forEach((id, i) => db.prepare("UPDATE workspaces SET position=? WHERE id=?").run(i, id));
  if (b.id && (b.name !== undefined || b.logo !== undefined)) db.prepare("UPDATE workspaces SET name=COALESCE(?,name), logo=COALESCE(?,logo) WHERE id=?").run(b.name ?? null, b.logo ?? null, b.id);
  return { ok: true };
});

const TABLES = ["reports", "rank_trackers", "gmb_trackers", "llm_trackers", "keyword_lists", "gsc_properties", "review_fetchers", "automations", "embeddings", "seo_tests", "gsc_trackers", "ga4_properties", "gmb_groups"];

export const DELETE = handler(async (req) => {
  const id = Number(new URL(req.url).searchParams.get("id"));
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) c FROM workspaces").get() as { c: number }).c;
  if (count <= 1) throw new Error("Cannot delete the last workspace");
  for (const t of TABLES) {
    const c = (db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE workspace_id=?`).get(id) as { c: number }).c;
    if (c > 0) throw new Error(`Workspace still has ${c} record(s) in ${t}. Move or delete them first.`);
  }
  db.prepare("DELETE FROM workspaces WHERE id=?").run(id);
  return { ok: true };
});
