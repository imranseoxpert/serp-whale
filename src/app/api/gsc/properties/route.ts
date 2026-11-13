import { handler, body } from "@/lib/api";
import { listProperties, availableSites, syncProperty } from "@/lib/tools/gsc";
import { getDb } from "@/lib/db";
export const GET = handler(async (req, { ws }) => { const sa = new URL(req.url).searchParams.get("sites_for"); if (sa) return availableSites(Number(sa)); return listProperties(ws); });
export const POST = handler(async (req, { ws }) => { const b = await body<{ site_url: string; service_account_id: number; sync?: boolean }>(req); const r = getDb().prepare("INSERT INTO gsc_properties (workspace_id, site_url, service_account_id) VALUES (?,?,?)").run(ws, b.site_url, b.service_account_id); const id = Number(r.lastInsertRowid); if (b.sync !== false) syncProperty(id, { full: true }).catch(console.error); return { id }; });
export const DELETE = handler(async (req) => { const id = Number(new URL(req.url).searchParams.get("id")); const db = getDb(); db.prepare("DELETE FROM gsc_rows WHERE property_id=?").run(id); db.prepare("DELETE FROM gsc_inspections WHERE property_id=?").run(id); db.prepare("DELETE FROM gsc_properties WHERE id=?").run(id); return { ok: true }; });
