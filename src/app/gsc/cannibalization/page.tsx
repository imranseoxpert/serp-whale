"use client";
import { useState } from "react";
import { useApi } from "@/components/api";
import { Page, Card, Spinner, Empty, Field, fmt, Badge } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { useProperties, GscPicker, DateRange, daysAgo } from "@/components/GscPicker";
type Row = { query: string; impressions: number; clicks: number; severity: number; pages: { page: string; clicks: number; impressions: number; position: number; share: number }[] };
export default function Cannibalization() {
  const props = useProperties(); const [pid, setPid] = useState<number | null>(null); const [from, setFrom] = useState(daysAgo(91)); const [to, setTo] = useState(daysAgo(2)); const [min, setMin] = useState(50);
  const { data, loading } = useApi<Row[]>(pid ? `/api/gsc/${pid}?view=cannibalization&from=${from}&to=${to}&min=${min}` : null, [pid, from, to, min]);
  return <Page title="Keyword cannibalization" desc="Queries where two or more of your pages each earn a meaningful share of impressions. Consolidate, canonicalize or differentiate the pages." actions={props.data?.length ? <GscPicker value={pid} onChange={setPid} props={props.data} /> : null}>
    {!props.data?.length ? <Empty>Connect a Search Console property first.</Empty> : <>
      <div className="card mb-4 flex flex-wrap items-end gap-3"><DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} /><Field label="Min impressions"><input className="input !w-24 !py-1" type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} /></Field></div>
      {loading && !data ? <Spinner /> : <Card><DataTable rows={data ?? []} rowKey={(r) => r.query} csvName="cannibalization.csv" columns={[{ key: "query", label: "Query", render: (r) => <span className="font-medium">{r.query}</span> }, { key: "severity", label: "Severity", numeric: true, render: (r) => <Badge tone={r.severity > 500 ? "bad" : r.severity > 100 ? "warn" : undefined}>{fmt(r.severity)}</Badge> }, { key: "impressions", label: "Impressions", numeric: true, render: (r) => fmt(r.impressions) }, { key: "clicks", label: "Clicks", numeric: true }, { key: "pages", label: "Competing pages", render: (r) => <div className="text-xs">{r.pages.map((p) => <div key={p.page} className="flex gap-2"><span className="w-10 text-right text-muted">{(p.share * 100).toFixed(0)}%</span><span className="w-10 text-right">#{p.position}</span><a className="text-brand truncate max-w-[420px]" href={p.page} target="_blank" rel="noreferrer">{p.page}</a></div>)}</div>, csv: (r) => r.pages.map((p) => `${p.page} (${(p.share * 100).toFixed(0)}%, #${p.position})`).join(" | ") }]} /></Card>}
    </>}
  </Page>;
}
