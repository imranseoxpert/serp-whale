import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { ga4Sync, ga4Summary } from "@/lib/tools/gsc";
import { daysAgoIso } from "@/lib/util";
export const GET = handler(async (req, { ws }) => { const u = new URL(req.url); const id = u.searchParams.get("id"); if (id) return ga4Summary(Number(id), u.searchParams.get("from") ?? daysAgoIso(90), u.searchParams.get("to") ?? daysAgoIso(1)); return getDb().prepare("SELECT p.*, (SELECT COUNT(*) FROM ga4_rows r WHERE r.property_id=p.id) rows FROM ga4_properties p WHERE workspace_id=? ORDER BY name").all(ws); });
export const POST = handler(async (req, { ws }) => { const b = await body<{ action?: string; id?: number; property_id?: string; name?: string; service_account_id?: number }>(req); if (b.action === "sync") return ga4Sync(b.id!, true); const r = getDb().prepare("INSERT INTO ga4_properties (workspace_id, property_id, name, service_account_id) VALUES (?,?,?,?)").run(ws, b.property_id, b.name ?? b.property_id, b.service_account_id); const id = Number(r.lastInsertRowid); ga4Sync(id, true).catch(console.error); return { id }; });
export const DELETE = handler(async (req) => { const id = Number(new URL(req.url).searchParams.get("id")); getDb().prepare("DELETE FROM ga4_rows WHERE property_id=?").run(id); getDb().prepare("DELETE FROM ga4_properties WHERE id=?").run(id); return { ok: true }; });
