import { handler, body } from "@/lib/api";
import { getReport, getItems, deleteReport, updateReport, cancelReport } from "@/lib/reports";
import { j } from "@/lib/db";

export const GET = handler(async (req, { params }) => {
  const id = Number(params.id);
  const r = getReport(id);
  if (!r) throw new Error("Report not found");
  const u = new URL(req.url);
  const kind = u.searchParams.get("kind") ?? undefined;
  const withItems = u.searchParams.get("items") !== "0";
  const kinds = u.searchParams.get("kinds");
  const byKind: Record<string, unknown[]> = {};
  if (kinds) for (const k of kinds.split(",")) byKind[k] = getItems(id, k);
  return { ...r, config: j(r.config, {}), summary: j(r.summary, {}), tags: j(r.tags, []), items: withItems && !kinds ? getItems(id, kind) : [], byKind };
});

export const DELETE = handler(async (_req, { params }) => { deleteReport(Number(params.id)); return { ok: true }; });

export const PATCH = handler(async (req, { params }) => {
  const b = await body<{ name?: string; tags?: string[]; cancel?: boolean }>(req);
  if (b.cancel) cancelReport(Number(params.id));
  const patch: Record<string, unknown> = {};
  if (b.name) patch.name = b.name;
  if (b.tags) patch.tags = b.tags;
  if (Object.keys(patch).length) updateReport(Number(params.id), patch);
  return { ok: true };
});
