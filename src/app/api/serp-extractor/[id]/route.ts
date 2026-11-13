import { handler, body } from "@/lib/api";
import { analyzeReport, metricsForReport } from "@/lib/tools/serp-extractor";
import type { MetricsSource } from "@/lib/keyword-metrics";

export const POST = handler(async (req, { params }) => {
  const id = Number(params.id);
  const b = await body<{ action: "analyze" | "metrics"; keywords?: string[]; backlinks?: boolean; traffic?: boolean; source?: MetricsSource }>(req);
  if (b.action === "analyze") return analyzeReport(id, { keywords: b.keywords, backlinks: b.backlinks ?? true, traffic: b.traffic ?? true });
  if (b.action === "metrics") return metricsForReport(id, b.keywords, b.source);
  throw new Error("Unknown action");
});
