import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";

export const GET = handler(async () => getDb().prepare("SELECT id, name, client_email, created_at FROM service_accounts ORDER BY id").all());

export const POST = handler(async (req) => {
  const b = await body<{ name: string; json: string }>(req);
  let parsed: { client_email?: string; private_key?: string };
  try { parsed = JSON.parse(b.json); } catch { throw new Error("Invalid JSON key file"); }
  if (!parsed.client_email || !parsed.private_key) throw new Error("JSON must contain client_email and private_key");
  const r = getDb().prepare("INSERT INTO service_accounts (name, client_email, json) VALUES (?,?,?)").run(b.name || parsed.client_email, parsed.client_email, b.json);
  return { id: Number(r.lastInsertRowid), client_email: parsed.client_email };
});

export const DELETE = handler(async (req) => {
  const id = Number(new URL(req.url).searchParams.get("id"));
  getDb().prepare("DELETE FROM service_accounts WHERE id=?").run(id);
  return { ok: true };
});
