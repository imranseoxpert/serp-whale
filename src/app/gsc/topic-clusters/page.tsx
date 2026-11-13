"use client";
import { useState } from "react";
import { useApi } from "@/components/api";
import { Page, Card, Spinner, Empty, Field, fmt, Button } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { useProperties, GscPicker, DateRange, daysAgo } from "@/components/GscPicker";
type C = { id: number; topic: string; queries: number; clicks: number; impressions: number; position: number; members: { query: string; clicks: number; impressions: number; position: number }[] };
export default function Topics() {
  const props = useProperties(); const [pid, setPid] = useState<number | null>(null); const [from, setFrom] = useState(daysAgo(91)); const [to, setTo] = useState(daysAgo(2)); const [th, setTh] = useState(0.8); const [go, setGo] = useState(0);
  const { data, loading, error } = useApi<C[]>(pid && go ? `/api/gsc/${pid}?view=topics&from=${from}&to=${to}&threshold=${th}` : null, [pid, from, to, th, go]);
  return <Page title="Topic clusters" desc="Groups your Search Console queries by meaning with embeddings (top 1,500 queries by impressions), so you can see how whole topics perform and spot gaps." actions={props.data?.length ? <GscPicker value={pid} onChange={setPid} props={props.data} /> : null}>
    {!props.data?.length ? <Empty>Connect a Search Console property first.</Empty> : <>
      <div className="card mb-4 flex flex-wrap items-end gap-3"><DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} /><Field label="Similarity threshold"><input className="input !w-24 !py-1" type="number" step={0.01} value={th} onChange={(e) => setTh(Number(e.target.value))} /></Field><Button variant="primary" onClick={() => setGo(go + 1)}>Cluster queries</Button><span className="text-xs text-muted">Uses the embedding model from Settings (vectors are cached).</span></div>
      {error && <div className="text-bad text-sm">{error}</div>}
      {loading ? <Spinner label="Embedding and clustering…" /> : data && <Card><DataTable rows={data} rowKey={(r) => r.id} csvName="topic-clusters.csv" defaultSort={{ key: "impressions", dir: "desc" }} columns={[{ key: "topic", label: "Topic", render: (r) => <span className="font-medium">{r.topic}</span> }, { key: "queries", label: "Queries", numeric: true }, { key: "clicks", label: "Clicks", numeric: true, render: (r) => fmt(r.clicks) }, { key: "impressions", label: "Impressions", numeric: true, render: (r) => fmt(r.impressions) }, { key: "position", label: "Position", numeric: true }, { key: "members", label: "Queries in topic", render: (r) => <span className="text-xs">{r.members.slice(0, 12).map((m) => `${m.query} (${m.clicks})`).join(", ")}{r.members.length > 12 ? ` +${r.members.length - 12}` : ""}</span>, csv: (r) => r.members.map((m) => m.query).join(" | ") }]} /></Card>}
    </>}
  </Page>;
}
