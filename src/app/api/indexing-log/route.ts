import { handler } from "@/lib/api";
import { getDb } from "@/lib/db";
export const GET = handler(async (req, { ws }) => { const p = new URL(req.url).searchParams.get("provider"); return p === "google" ? getDb().prepare("SELECT * FROM indexing_log WHERE workspace_id=? AND provider='google' ORDER BY id DESC LIMIT 500").all(ws) : getDb().prepare("SELECT * FROM indexing_log WHERE workspace_id=? ORDER BY id DESC LIMIT 500").all(ws); });
