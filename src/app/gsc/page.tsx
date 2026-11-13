"use client";
import { useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, Button, Field, Empty, fmt, Badge } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { useProperties, GscPicker, DateRange, GscConnect, daysAgo } from "@/components/GscPicker";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, ReferenceLine } from "recharts";

type Perf = { daily: { date: string; clicks: number; impressions: number; ctr: number; position: number }[]; totals: { clicks: number; impressions: number; ctr: number; position: number; queries: number; pages: number }; prevTotals: { clicks: number; impressions: number; ctr: number; position: number }; queries: { query: string; clicks: number; impressions: number; ctr: number; position: number; pages: number; prev_clicks: number | null; prev_position: number | null }[]; pages: { page: string; clicks: number; impressions: number; ctr: number; position: number; queries: number }[]; annotations: { id: number; date: string; text: string; type: string }[] };
const GOOGLE_UPDATES = [{ date: "2024-03-05", name: "Mar 2024 core" }, { date: "2024-08-15", name: "Aug 2024 core" }, { date: "2024-11-11", name: "Nov 2024 core" }, { date: "2024-12-12", name: "Dec 2024 core" }, { date: "2025-03-13", name: "Mar 2025 core" }, { date: "2025-06-30", name: "Jun 2025 core" }, { date: "2025-12-11", name: "Dec 2025 core" }, { date: "2026-03-26", name: "Mar 2026 core" }, { date: "2026-08-20", name: "Aug 2026 core" }];

export default function Gsc() {
  const props = useProperties();
  const [pid, setPid] = useState<number | null>(null);
  const [from, setFrom] = useState(daysAgo(91)); const [to, setTo] = useState(daysAgo(2));
  const [f, setF] = useState({ query: "", queryMode: "contains", page: "", pageMode: "contains", minImpressions: "", posMin: "", posMax: "" });
  const [applied, setApplied] = useState(f);
  const [tab, setTab] = useState("queries"); const [busy, setBusy] = useState(false); const [ann, setAnn] = useState("");
  const qs = new URLSearchParams({ from, to, ...Object.fromEntries(Object.entries(applied).filter(([, v]) => v)) }).toString();
  const { data, loading, reload } = useApi<Perf>(pid ? `/api/gsc/${pid}?${qs}` : null, [pid, qs]);
  const ga4 = useApi<{ id: number; name: string }[]>("/api/ga4");
  const [ga4Id, setGa4Id] = useState<number | null>(null);
  const ga4Data = useApi<{ daily: { date: string; organic: number; key_events: number; revenue: number }[] }>(ga4Id ? `/api/ga4?id=${ga4Id}&from=${from}&to=${to}` : null, [ga4Id, from, to]);
  const prop = props.data?.find((p) => p.id === pid);
  const pct = (a?: number | null, b?: number | null) => (a != null && b ? <span className={`text-[11px] ml-1 ${a >= b ? "text-ok" : "text-bad"}`}>{a >= b ? "▲" : "▼"}{Math.abs(((a - b) / b) * 100).toFixed(0)}%</span> : null);
  const chart = (data?.daily ?? []).map((d) => ({ ...d, ctr: Number((d.ctr * 100).toFixed(2)), position: Number(d.position.toFixed(1)), ga4: ga4Data.data?.daily.find((g) => g.date === d.date)?.organic ?? null }));
  const aiFilter = async () => { const q = prompt("Describe the filter in plain English (e.g. 'questions about pricing on blog pages, position worse than 10')"); if (!q) return; setBusy(true); try { const r = await api<{ filter: Record<string, string> }>("/api/ai/filter", { body: { text: q } }); const nf = { ...f, ...r.filter }; setF(nf); setApplied(nf); } catch (e) { alert((e as Error).message); } finally { setBusy(false); } };
  return (
    <Page title="Search Console performance" desc="Unlimited history stored locally (synced daily), regex and plain-English filters, period comparison, annotations, Google update markers and GA4 overlays." actions={props.data?.length ? <><GscPicker value={pid} onChange={setPid} props={props.data} /><Button loading={busy} onClick={async () => { if (!pid) return; setBusy(true); try { await api(`/api/gsc/${pid}`, { body: { action: "sync" } }); reload(); props.reload(); } finally { setBusy(false); } }}>Sync now</Button><GscConnect onDone={() => props.reload()} /></> : <GscConnect onDone={() => props.reload()} />}>
      {props.loading && !props.data ? <Spinner /> : !props.data?.length ? <Empty>Connect a Search Console property to start syncing. Data beyond Google&apos;s 16-month window accumulates here automatically.</Empty> : <>
        <div className="card mb-4 flex flex-wrap items-end gap-3">
          <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />
          <Field label="Query"><div className="flex gap-1"><select className="input !w-auto !py-1" value={f.queryMode} onChange={(e) => setF({ ...f, queryMode: e.target.value })}><option value="contains">contains</option><option value="not_contains">doesn&apos;t contain</option><option value="exact">equals</option><option value="regex">regex</option></select><input className="input !w-44 !py-1" value={f.query} onChange={(e) => setF({ ...f, query: e.target.value })} /></div></Field>
          <Field label="Page"><div className="flex gap-1"><select className="input !w-auto !py-1" value={f.pageMode} onChange={(e) => setF({ ...f, pageMode: e.target.value })}><option value="contains">contains</option><option value="not_contains">doesn&apos;t contain</option><option value="exact">equals</option><option value="regex">regex</option></select><input className="input !w-44 !py-1" value={f.page} onChange={(e) => setF({ ...f, page: e.target.value })} /></div></Field>
          <Field label="Min impr."><input className="input !w-20 !py-1" value={f.minImpressions} onChange={(e) => setF({ ...f, minImpressions: e.target.value })} /></Field>
          <Field label="Position"><div className="flex gap-1"><input className="input !w-14 !py-1" placeholder="min" value={f.posMin} onChange={(e) => setF({ ...f, posMin: e.target.value })} /><input className="input !w-14 !py-1" placeholder="max" value={f.posMax} onChange={(e) => setF({ ...f, posMax: e.target.value })} /></div></Field>
          <Button variant="primary" onClick={() => setApplied(f)}>Apply</Button><Button onClick={aiFilter} loading={busy}>AI filter</Button>
          {ga4.data && ga4.data.length > 0 && <Field label="GA4 overlay"><select className="input !w-auto !py-1" value={ga4Id ?? ""} onChange={(e) => setGa4Id(Number(e.target.value) || null)}><option value="">none</option>{ga4.data.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>}
          <span className="text-xs text-muted ml-auto">{fmt(prop?.rows)} rows · {prop?.first_date} → {prop?.last_date} · last sync {prop?.last_sync ?? "never"}</span>
        </div>
        {loading && !data ? <Spinner /> : data && <>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
            <Stat label="Clicks" value={<span>{fmt(data.totals.clicks)}{pct(data.totals.clicks, data.prevTotals.clicks)}</span>} sub={`prev ${fmt(data.prevTotals.clicks)}`} /><Stat label="Impressions" value={<span>{fmt(data.totals.impressions)}{pct(data.totals.impressions, data.prevTotals.impressions)}</span>} /><Stat label="CTR" value={`${((data.totals.ctr ?? 0) * 100).toFixed(2)}%`} sub={`prev ${((data.prevTotals.ctr ?? 0) * 100).toFixed(2)}%`} /><Stat label="Avg position" value={data.totals.position?.toFixed(1) ?? "–"} sub={`prev ${data.prevTotals.position?.toFixed(1) ?? "–"}`} /><Stat label="Queries" value={fmt(data.totals.queries)} /><Stat label="Pages" value={fmt(data.totals.pages)} />
          </div>
          <Card className="mb-4" title="Clicks, impressions & position" actions={<div className="flex gap-1"><input className="input !py-1 !w-56" placeholder="Annotate (e.g. site migration)" value={ann} onChange={(e) => setAnn(e.target.value)} /><Button size="sm" onClick={async () => { await api("/api/annotations", { body: { owner_type: "gsc", owner_id: pid, date: to, text: ann } }); setAnn(""); reload(); }}>Add at end date</Button></div>}>
            <div className="h-64"><ResponsiveContainer><LineChart data={chart}><XAxis dataKey="date" tick={{ fontSize: 10 }} /><YAxis yAxisId="l" tick={{ fontSize: 10 }} width={45} /><YAxis yAxisId="r" orientation="right" reversed tick={{ fontSize: 10 }} width={30} /><Tooltip /><Legend /><Line yAxisId="l" dataKey="clicks" stroke="#0f766e" dot={false} strokeWidth={2} /><Line yAxisId="l" dataKey="impressions" stroke="#a78bfa" dot={false} /><Line yAxisId="r" dataKey="position" stroke="#f59e0b" dot={false} />{ga4Id && <Line yAxisId="l" dataKey="ga4" name="GA4 organic sessions" stroke="#ef4444" dot={false} />}{data.annotations.map((a) => <ReferenceLine key={a.id} yAxisId="l" x={a.date} stroke="#6366f1" strokeDasharray="3 3" label={{ value: a.text.slice(0, 20), fontSize: 9 }} />)}{GOOGLE_UPDATES.filter((u) => u.date >= from && u.date <= to).map((u) => <ReferenceLine key={u.date} yAxisId="l" x={u.date} stroke="#dc2626" strokeDasharray="2 4" label={{ value: u.name, fontSize: 8, position: "insideTopRight" }} />)}</LineChart></ResponsiveContainer></div>
          </Card>
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "queries", label: `Queries (${data.queries.length})` }, { id: "pages", label: `Pages (${data.pages.length})` }]} />
          {tab === "queries" && <Card><DataTable rows={data.queries} rowKey={(r) => r.query} csvName="gsc-queries.csv" columns={[{ key: "query", label: "Query", render: (r) => <span className="font-medium">{r.query}</span> }, { key: "clicks", label: "Clicks", numeric: true, render: (r) => <span>{fmt(r.clicks)}{pct(r.clicks, r.prev_clicks)}</span> }, { key: "impressions", label: "Impressions", numeric: true, render: (r) => fmt(r.impressions) }, { key: "ctr", label: "CTR", numeric: true, render: (r) => (r.ctr * 100).toFixed(1) + "%" }, { key: "position", label: "Position", numeric: true, render: (r) => <span>{r.position.toFixed(1)}{r.prev_position != null && <span className={`text-[11px] ml-1 ${r.position <= r.prev_position ? "text-ok" : "text-bad"}`}>{r.position <= r.prev_position ? "▲" : "▼"}{Math.abs(r.prev_position - r.position).toFixed(1)}</span>}</span> }, { key: "pages", label: "Pages", numeric: true, render: (r) => r.pages > 1 ? <Badge tone="warn">{r.pages}</Badge> : r.pages }]} /></Card>}
          {tab === "pages" && <Card><DataTable rows={data.pages} rowKey={(r) => r.page} csvName="gsc-pages.csv" columns={[{ key: "page", label: "Page", render: (r) => <a className="text-brand text-xs break-all" href={r.page} target="_blank" rel="noreferrer">{r.page}</a> }, { key: "clicks", label: "Clicks", numeric: true, render: (r) => fmt(r.clicks) }, { key: "impressions", label: "Impressions", numeric: true, render: (r) => fmt(r.impressions) }, { key: "ctr", label: "CTR", numeric: true, render: (r) => (r.ctr * 100).toFixed(1) + "%" }, { key: "position", label: "Position", numeric: true, render: (r) => r.position.toFixed(1) }, { key: "queries", label: "Queries", numeric: true }]} /></Card>}
        </>}
      </>}
    </Page>
  );
}
