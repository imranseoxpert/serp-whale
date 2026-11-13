import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
export const GET = handler(async (req) => { const u = new URL(req.url); return getDb().prepare("SELECT * FROM annotations WHERE owner_type=? AND owner_id=? ORDER BY date").all(u.searchParams.get("type"), Number(u.searchParams.get("id"))); });
export const POST = handler(async (req) => { const b = await body<{ owner_type: string; owner_id: number; date: string; text: string; type?: string }>(req); const r = getDb().prepare("INSERT INTO annotations (owner_type, owner_id, date, text, type) VALUES (?,?,?,?,?)").run(b.owner_type, b.owner_id, b.date, b.text, b.type ?? "note"); return { id: Number(r.lastInsertRowid) }; });
export const DELETE = handler(async (req) => { getDb().prepare("DELETE FROM annotations WHERE id=?").run(Number(new URL(req.url).searchParams.get("id"))); return { ok: true }; });
