"use client";
import { useState } from "react";
import Link from "next/link";
import { api, useApi } from "@/components/api";
import { Page, Card, Spinner, Empty, Field, Button, Modal } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { useProperties } from "@/components/GscPicker";
type T = { id: number; name: string; site_url: string; property_id: number; keywords: string[]; tags: string[]; created_at: string };
export default function GscTrackers() {
  const props = useProperties(); const { data, reload } = useApi<T[]>("/api/gsc/trackers"); const [open, setOpen] = useState(false);
  const [f, setF] = useState({ property_id: 0, name: "", keywords: "", auto: 0, tags: "" });
  const create = async () => { await api("/api/gsc/trackers", { body: { property_id: f.property_id || props.data?.[0]?.id, name: f.name, keywords: f.keywords.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean), auto: f.auto || undefined, tags: f.tags.split(",").map((s) => s.trim()).filter(Boolean) } }); setOpen(false); reload(); };
  return <Page title="GSC Rank Tracker" desc="Free rank tracking from Search Console data: 16+ months of history, weekly movers, top-1/3/10 counts, pages, CTR gaps and AI explanations of movement. No DataForSEO cost." actions={<Button variant="primary" onClick={() => setOpen(true)} disabled={!props.data?.length}>New tracker</Button>}>
    {!props.data?.length ? <Empty>Connect a Search Console property first (Search Console → Performance).</Empty> : !data ? <Spinner /> : data.length === 0 ? <Empty>No GSC trackers yet.</Empty> : <Card><DataTable rows={data} rowKey={(r) => r.id} columns={[{ key: "name", label: "Tracker", render: (r) => <Link href={`/gsc-rank-tracker/${r.id}`} className="font-medium hover:underline">{r.name}</Link> }, { key: "site_url", label: "Property" }, { key: "keywords", label: "Keywords", numeric: true, render: (r) => r.keywords.length }, { key: "tags", label: "Tags", render: (r) => r.tags.join(", ") }, { key: "id", label: "", render: (r) => <div className="flex gap-2 text-xs"><button className="text-brand" onClick={async () => { await api("/api/gsc/trackers", { method: "PATCH", body: { id: r.id, clone: true } }); reload(); }}>duplicate</button><button className="text-bad" onClick={async () => { if (confirm("Remove tracker?")) { await api(`/api/gsc/trackers?id=${r.id}`, { method: "DELETE" }); reload(); } }}>remove</button></div> }]} /></Card>}
    <Modal open={open} onClose={() => setOpen(false)} title="New GSC rank tracker">
      <Field label="Property"><select className="input" value={f.property_id} onChange={(e) => setF({ ...f, property_id: Number(e.target.value) })}>{props.data?.map((p) => <option key={p.id} value={p.id}>{p.site_url}</option>)}</select></Field>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Keywords (one per line; must match Search Console queries)"><textarea className="input h-32 font-mono text-xs" value={f.keywords} onChange={(e) => setF({ ...f, keywords: e.target.value })} /></Field>
      <Field label="…or auto-pick top N queries by clicks (last 90 days)"><input className="input" type="number" value={f.auto} onChange={(e) => setF({ ...f, auto: Number(e.target.value) })} /></Field>
      <Field label="Tags (comma separated)"><input className="input" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
      <div className="mt-3"><Button variant="primary" onClick={create} disabled={!f.name}>Create</Button></div>
    </Modal>
  </Page>;
}
