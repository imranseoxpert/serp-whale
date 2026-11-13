import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";
import { getSetting } from "@/lib/settings";
export const POST = handler(async (req, { ws }) => {
  const b = await body<{ urls: string[]; host?: string; engines?: string[]; key?: string }>(req);
  const key = b.key || getSetting("indexnow_key"); if (!key) throw new Error("IndexNow key missing (Settings → Indexing)");
  const urls = (b.urls ?? []).map((u) => u.trim()).filter(Boolean); if (!urls.length) throw new Error("No URLs");
  const host = b.host || new URL(urls[0]).host;
  const results: { engine: string; status: number; body: string }[] = [];
  for (const e of (b.engines?.length ? b.engines : ["api.indexnow.org"])) {
    try { const r = await fetch(`https://${e}/indexnow`, { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList: urls.slice(0, 10000) }) }); const t = await r.text(); results.push({ engine: e, status: r.status, body: t.slice(0, 200) }); for (const u of urls) getDb().prepare("INSERT INTO indexing_log (workspace_id, provider, url, type, status, response) VALUES (?,?,?,?,?,?)").run(ws, e, u, "indexnow", r.status < 300 ? "ok" : "error", `${r.status} ${t.slice(0, 100)}`); }
    catch (err) { results.push({ engine: e, status: 0, body: (err as Error).message }); }
  }
  return { results, keyLocation: `https://${host}/${key}.txt` };
});
