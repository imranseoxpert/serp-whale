import { handler, body, num } from "@/lib/api";
import { lists, createList } from "@/lib/tools/keyword-lists";
import { getDb } from "@/lib/db";

export const GET = handler(async (_req, { ws }) => lists(ws));

export const POST = handler(async (req, { ws }) => {
  const b = await body<{ name: string; location_code?: number; location_name?: string; language_code?: string }>(req);
  if (!b.name?.trim()) throw new Error("Name required");
  return { id: createList(ws, b.name.trim(), num(b.location_code, 2840), b.location_name ?? "United States", b.language_code ?? "en") };
});

export const PATCH = handler(async (req) => {
  const b = await body<{ id: number; name: string }>(req);
  getDb().prepare("UPDATE keyword_lists SET name=? WHERE id=?").run(b.name, b.id);
  return { ok: true };
});

export const DELETE = handler(async (req) => {
  const id = Number(new URL(req.url).searchParams.get("id"));
  getDb().prepare("DELETE FROM keywords WHERE list_id=?").run(id);
  getDb().prepare("DELETE FROM keyword_lists WHERE id=?").run(id);
  return { ok: true };
});
