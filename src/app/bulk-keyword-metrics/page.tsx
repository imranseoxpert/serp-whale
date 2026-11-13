"use client";
import { useState } from "react";
import { Page, Field } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";
import { METRIC_SOURCES } from "@/lib/shared/metrics";

export default function BulkMetrics() {
  const [source, setSource] = useState("labs");
  const [intent, setIntent] = useState(false);
  const src = METRIC_SOURCES.find((m) => m.id === source);
  return (
    <Page title="Bulk Keyword Metrics" desc="Search volume, CPC, difficulty, competition and trend for large keyword lists. Pick any of six DataForSEO sources; keywords without volume are not charged.">
      <KeywordJobForm endpoint="/api/bulk-keyword-metrics" basePath="/bulk-keyword-metrics" stashKey="bulk-metrics" extraValues={{ source, intent }} estimate={(n) => `${src?.pricePer1k} per 1,000 → ~$${((n / 1000) * (source === "labs" ? 11 : 0.1)).toFixed(3)}`} extra={<>
        <Field label="Metrics source" hint={src?.note}><select className="input" value={source} onChange={(e) => setSource(e.target.value)}>{METRIC_SOURCES.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        {source !== "labs" && <label className="inline-flex items-center gap-2 text-sm mt-5"><input type="checkbox" checked={intent} onChange={(e) => setIntent(e.target.checked)} /> Also classify search intent (+$0.0001/kw)</label>}
      </>} />
      <ReportsIndex tool="bulk-keyword-metrics" basePath="/bulk-keyword-metrics" summaryCols={[{ label: "Source", value: (r) => String(r.config.source ?? "") }]} />
    </Page>
  );
}
