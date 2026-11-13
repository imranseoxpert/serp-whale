import { handler } from "@/lib/api";
import { listReports } from "@/lib/reports";
import { j } from "@/lib/db";

export const GET = handler(async (req, { ws }) => {
  const tool = new URL(req.url).searchParams.get("tool") ?? "";
  return listReports(ws, tool).map((r) => ({ ...r, config: j(r.config, {}), summary: j(r.summary, {}), tags: j(r.tags, []) }));
});
