"use client";
import { useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Spinner, Empty, Field, Button, Modal, Stat, fmt, Badge } from "@/components/ui";
import { useProperties, daysAgo } from "@/components/GscPicker";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Legend } from "recharts";
type T = { id: number; name: string; type: string; site_url: string; start_date: string; end_date: string | null; status: string; config: Record<string, string[] | number> };
type Agg = { clicks: number; impressions: number; ctr: number; position: number };
type Res = { before?: Agg; after?: Agg; old_after?: Agg; change?: Record<string, number | null>; control?: { before: Agg; after: Agg }; variant?: { before: Agg; after: Agg }; uplift?: Record<string, number | null>; series: { date: string; clicks: number; impressions: number }[]; control_series?: { date: string; clicks: number }[]; periods: { baseline: string[]; test: string[] } };
export default function SeoTests() {
  const props = useProperties(); const { data, reload } = useApi<T[]>("/api/gsc/tests"); const [open, setOpen] = useState(false); const [sel, setSel] = useState<number | null>(null);
  const detail = useApi<{ test: T; result: Res }>(sel ? `/api/gsc/tests?id=${sel}` : null, [sel]);
  const [f, setF] = useState({ property_id: 0, name: "", type: "time", start_date: daysAgo(14), end_date: "", pages: "", from_pages: "", to_pages: "", control: "", variant: "", baseline_days: 28 });
  const create = async () => { const lines = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean); await api("/api/gsc/tests", { body: { property_id: f.property_id || props.data?.[0]?.id, name: f.name, type: f.type, start_date: f.start_date, end_date: f.end_date || undefined, config: { pages: lines(f.pages), from_pages: lines(f.from_pages), to_pages: lines(f.to_pages), control: lines(f.control), variant: lines(f.variant), baseline_days: f.baseline_days } } }); setOpen(false); reload(); };
  const r = detail.data?.result; const t = detail.data?.test;
  const pct = (v?: number | null) => v == null ? "–" : <span className={v >= 0 ? "text-ok" : "text-bad"}>{v >= 0 ? "+" : ""}{v}%</span>;
  return <Page title="SEO tests" desc="Measure changes with Search Console data: time-based (before/after on the same pages), URL switch (old URLs → new URLs) and split tests (control vs variant pages, uplift adjusted for the control group)." actions={<Button variant="primary" onClick={() => setOpen(true)} disabled={!props.data?.length}>New test</Button>}>
    {!props.data?.length ? <Empty>Connect a Search Console property first.</Empty> : <div className="grid lg:grid-cols-3 gap-4">
      <Card title="Tests">{!data ? <Spinner /> : data.length === 0 ? <Empty>No tests yet</Empty> : <ul className="divide-y divide-line text-sm">{data.map((x) => <li key={x.id} className="py-2"><button className={`text-left w-full ${sel === x.id ? "font-semibold" : ""}`} onClick={() => setSel(x.id)}><div>{x.name} <Badge>{x.type}</Badge> <Badge tone={x.end_date ? undefined : "ok"}>{x.end_date ? "ended" : "running"}</Badge></div><div className="text-xs text-muted">{x.site_url} · from {x.start_date}{x.end_date ? ` to ${x.end_date}` : ""}</div></button><div className="flex gap-2 mt-1 text-xs">{!x.end_date && <button className="text-brand" onClick={async () => { await api("/api/gsc/tests", { method: "PATCH", body: { id: x.id, end_date: daysAgo(2), status: "ended" } }); reload(); }}>end now</button>}<button className="text-bad" onClick={async () => { if (confirm("Remove this test?")) { await api(`/api/gsc/tests?id=${x.id}`, { method: "DELETE" }); if (sel === x.id) setSel(null); reload(); } }}>remove</button></div></li>)}</ul>}</Card>
      <div className="lg:col-span-2">{!sel ? <Empty>Select a test</Empty> : !r || !t ? <Spinner /> : <>
        <div className="text-xs text-muted mb-2">Baseline {r.periods.baseline.join(" → ")} · Test {r.periods.test.join(" → ")}</div>
        {t.type !== "split" ? <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat label="Clicks" value={<span>{fmt(r.after?.clicks)} {pct(r.change?.clicks)}</span>} sub={`before ${fmt(r.before?.clicks)}`} /><Stat label="Impressions" value={<span>{fmt(r.after?.impressions)} {pct(r.change?.impressions)}</span>} sub={`before ${fmt(r.before?.impressions)}`} /><Stat label="CTR" value={<span>{((r.after?.ctr ?? 0) * 100).toFixed(2)}% {pct(r.change?.ctr)}</span>} /><Stat label="Position" value={<span>{r.after?.position?.toFixed(1)} <span className={`text-sm ${(r.change?.position ?? 0) <= 0 ? "text-ok" : "text-bad"}`}>{r.change?.position != null ? (r.change.position > 0 ? "+" : "") + r.change.position : ""}</span></span>} sub={`before ${r.before?.position?.toFixed(1)}`} /></div>
          : <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat label="Variant clicks" value={`${fmt(r.variant?.before.clicks)} → ${fmt(r.variant?.after.clicks)}`} /><Stat label="Control clicks" value={`${fmt(r.control?.before.clicks)} → ${fmt(r.control?.after.clicks)}`} /><Stat label="Uplift (clicks, vs control)" value={pct(r.uplift?.clicks)} /><Stat label="Uplift (impressions)" value={pct(r.uplift?.impressions)} /></div>}
        {t.type === "url_switch" && r.old_after && <div className="text-xs text-muted mb-2">Old URLs still received {fmt(r.old_after.clicks)} clicks during the test period (redirect leakage).</div>}
        <Card><div className="h-64"><ResponsiveContainer><LineChart data={r.series.map((s) => ({ ...s, control: r.control_series?.find((c) => c.date === s.date)?.clicks ?? null }))}><XAxis dataKey="date" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} width={40} /><Tooltip /><Legend /><Line dataKey="clicks" stroke="#0f766e" dot={false} strokeWidth={2} />{t.type === "split" && <Line dataKey="control" stroke="#94a3b8" dot={false} />}<ReferenceLine x={t.start_date} stroke="#dc2626" label={{ value: "start", fontSize: 10 }} /></LineChart></ResponsiveContainer></div></Card>
      </>}</div>
    </div>}
    <Modal open={open} onClose={() => setOpen(false)} title="New SEO test">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Property"><select className="input" value={f.property_id} onChange={(e) => setF({ ...f, property_id: Number(e.target.value) })}>{props.data?.map((p) => <option key={p.id} value={p.id}>{p.site_url}</option>)}</select></Field>
        <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="time">Time-based (before / after)</option><option value="url_switch">URL switch</option><option value="split">Split test (control vs variant)</option></select></Field>
        <Field label="Baseline days"><input className="input" type="number" value={f.baseline_days} onChange={(e) => setF({ ...f, baseline_days: Number(e.target.value) })} /></Field>
        <Field label="Start date"><input className="input" type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
        <Field label="End date (blank = rolling)"><input className="input" type="date" value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></Field>
        {f.type === "time" && <Field label="Pages (one URL per line)" className="col-span-2"><textarea className="input h-24 text-xs" value={f.pages} onChange={(e) => setF({ ...f, pages: e.target.value })} /></Field>}
        {f.type === "url_switch" && <><Field label="Old URLs"><textarea className="input h-24 text-xs" value={f.from_pages} onChange={(e) => setF({ ...f, from_pages: e.target.value })} /></Field><Field label="New URLs"><textarea className="input h-24 text-xs" value={f.to_pages} onChange={(e) => setF({ ...f, to_pages: e.target.value })} /></Field></>}
        {f.type === "split" && <><Field label="Control pages (unchanged)"><textarea className="input h-24 text-xs" value={f.control} onChange={(e) => setF({ ...f, control: e.target.value })} /></Field><Field label="Variant pages (changed)"><textarea className="input h-24 text-xs" value={f.variant} onChange={(e) => setF({ ...f, variant: e.target.value })} /></Field></>}
      </div>
      <div className="mt-3"><Button variant="primary" onClick={create} disabled={!f.name}>Create</Button></div>
    </Modal>
  </Page>;
}
