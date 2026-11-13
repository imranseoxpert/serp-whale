import { handler } from "@/lib/api";
import { startLogAnalysis } from "@/lib/tools/log-analysis";
export const POST = handler(async (req, { ws }) => {
  const fd = await req.formData();
  const files = fd.getAll("files") as File[]; if (!files.length) throw new Error("Upload at least one log file");
  const lines: string[] = [];
  for (const f of files) { let buf = Buffer.from(await f.arrayBuffer()); if (f.name.endsWith(".gz")) { const { gunzipSync } = await import("node:zlib"); buf = gunzipSync(buf); } lines.push(...buf.toString("utf8").split(/\r?\n/).filter(Boolean)); }
  const sitemapUrls = String(fd.get("sitemapUrls") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { id: startLogAnalysis(ws, { name: String(fd.get("name") ?? "") || undefined, robots: String(fd.get("robots") ?? "") || undefined, sitemapUrls, staleDays: Number(fd.get("staleDays") ?? 30) }, lines) };
});
