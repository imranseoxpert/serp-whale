import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { createShare } from "@/lib/tools/share";
import { getSetting } from "@/lib/settings";
export const GET = handler(async () => ({ shares: getDb().prepare("SELECT id, token, owner_type, owner_id, title, logo, password IS NOT NULL has_password, created_at FROM shared_reports ORDER BY id DESC").all(), base: getSetting("report_domain", "") }));
export const POST = handler(async (req) => { const b = await body<{ owner_type: string; owner_id: number; password?: string; title?: string; logo?: string }>(req); const token = createShare(b.owner_type, b.owner_id, { password: b.password, title: b.title, logo: b.logo || getSetting("brand_logo") }); return { token, url: `${getSetting("report_domain", "")}/share/${token}` }; });
export const DELETE = handler(async (req) => { getDb().prepare("DELETE FROM shared_reports WHERE id=?").run(Number(new URL(req.url).searchParams.get("id"))); return { ok: true }; });
