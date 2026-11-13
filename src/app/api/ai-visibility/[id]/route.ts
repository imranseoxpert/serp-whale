import { handler } from "@/lib/api";
import { summarize } from "@/lib/tools/ai-visibility";
import { getReport, getItems } from "@/lib/reports";
import { j } from "@/lib/db";
export const GET = handler(async (req, { params }) => {
  const id = Number(params.id); const r = getReport(id); if (!r) throw new Error("Not found");
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind) return getItems(id, kind);
  return { ...r, config: j(r.config, {}), summary: r.status === "done" ? summarize(id) : j(r.summary, {}), cited_pages: getItems(id, "cited_page") };
});
