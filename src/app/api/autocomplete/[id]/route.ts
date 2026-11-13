import { handler, body } from "@/lib/api";
import { checkAutocompleteMetrics, type AutoConfig } from "@/lib/tools/autocomplete";
import { getReport } from "@/lib/reports";

export const POST = handler(async (req, { params }) => {
  const id = Number(params.id);
  const b = await body<{ action: "metrics" | "amazon_volume"; source?: AutoConfig["source"] }>(req);
  const r = getReport(id); if (!r) throw new Error("Not found");
  const c = JSON.parse(r.config) as AutoConfig;
  await checkAutocompleteMetrics(id, { ...c, source: b.source ?? c.source }, b.action === "amazon_volume");
  return { ok: true };
});
