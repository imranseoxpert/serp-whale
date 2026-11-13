"use client";
import { useState } from "react";
import Link from "next/link";
import { api, useApi } from "@/components/api";
import { Page, Card, Button, Field, Spinner, Empty, Stat, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend } from "recharts";

type G = { id: number; name: string; locations: number };
type Detail = { group: G; trackers: { id: number; name: string; business_name: string; keywords: number; arp: number | null; solv: number | null; top3: number; points: number; prev_arp: number | null; prev_solv: number | null; series: { date: string; arp: number | null; solv: number | null }[] }[]; summary: { locations: number; avg_arp: number | null; avg_solv: number | null } };

export default function Groups() {
  const groups = useApi<G[]>("/api/gmb-groups");
  const trackers = useApi<{ id: number; name: string; group_id: number | null }[]>("/api/gmb-tracker");
  const [sel, setSel] = useState<number | null>(null);
  const detail = useApi<Detail>(sel ? `/api/gmb-groups?id=${sel}` : null, [sel]);
  const [name, setName] = useState("");
  if (!groups.data) return <Spinner />;
  const d = detail.data;
  const dates = Array.from(new Set((d?.trackers ?? []).flatMap((t) => t.series.map((s) => s.date)))).sort();
  const chart = dates.map((date) => { const row: Record<string, unknown> = { date }; for (const t of d?.trackers ?? []) { const s = t.series.find((x) => x.date === date); if (s) row[t.name] = s.arp; } return row; });
  return (
    <Page title="GMB Report Groups" desc="Combine several Maps reports (multi-location businesses) into one aggregated dashboard: average rank, Share of Local Voice and trends per location.">
      <div className="grid lg:grid-cols-4 gap-4">
        <Card title="Groups">
          <div className="flex gap-1 mb-2"><input className="input" placeholder="New group name" value={name} onChange={(e) => setName(e.target.value)} /><Button onClick={async () => { if (!name) return; await api("/api/gmb-groups", { body: { name } }); setName(""); groups.reload(); }}>Add</Button></div>
          {groups.data.length === 0 && <Empty>No groups yet</Empty>}
          <ul className="divide-y divide-line text-sm">{groups.data.map((g) => <li key={g.id} className="py-1.5 flex items-center"><button className={`flex-1 text-left ${sel === g.id ? "font-semibold" : ""}`} onClick={() => setSel(g.id)}>{g.name} <span className="text-muted text-xs">({g.locations})</span></button><button className="text-xs text-bad" onClick={async () => { if (confirm("Delete group?")) { await api(`/api/gmb-groups?id=${g.id}`, { method: "DELETE" }); setSel(null); groups.reload(); } }}>×</button></li>)}</ul>
          {sel && <div className="mt-3"><Field label="Add report to group"><select className="input" onChange={async (e) => { if (!e.target.value) return; await api("/api/gmb-groups", { method: "PATCH", body: { id: sel, add: [Number(e.target.value)] } }); detail.reload(); groups.reload(); trackers.reload(); }}><option value="">—</option>{(trackers.data ?? []).filter((t) => t.group_id !== sel).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field></div>}
        </Card>
        <div className="lg:col-span-3">
          {!sel ? <Empty>Select a group</Empty> : !d ? <Spinner /> : <>
            <div className="grid grid-cols-3 gap-3 mb-4"><Stat label="Locations" value={d.summary.locations} /><Stat label="Average rank (all locations)" value={d.summary.avg_arp ?? "–"} /><Stat label="Average SoLV" value={d.summary.avg_solv != null ? `${d.summary.avg_solv}%` : "–"} /></div>
            <Card title="Average rank trend per location" className="mb-4"><div className="h-56"><ResponsiveContainer><LineChart data={chart}><XAxis dataKey="date" tick={{ fontSize: 10 }} /><YAxis reversed domain={[1, 21]} tick={{ fontSize: 10 }} width={30} /><Tooltip /><Legend />{d.trackers.map((t, i) => <Line key={t.id} dataKey={t.name} stroke={["#0f766e", "#f59e0b", "#6366f1", "#dc2626", "#16a34a", "#0ea5e9", "#a855f7", "#f97316"][i % 8]} dot={false} connectNulls />)}</LineChart></ResponsiveContainer></div></Card>
            <Card><DataTable rows={d.trackers} rowKey={(r) => r.id} csvName={`${d.group.name}.csv`} columns={[{ key: "name", label: "Location", render: (r) => <Link href={`/gmb-tracker/${r.id}`} className="font-medium hover:underline">{r.name}</Link> }, { key: "keywords", label: "Keywords", numeric: true }, { key: "points", label: "Points", numeric: true }, { key: "arp", label: "Avg rank", numeric: true, render: (r) => <span>{r.arp ?? "–"}{r.prev_arp != null && r.arp != null && <span className={`ml-1 text-[10px] ${r.arp < r.prev_arp ? "text-ok" : r.arp > r.prev_arp ? "text-bad" : ""}`}>{r.arp < r.prev_arp ? "▲" : r.arp > r.prev_arp ? "▼" : ""}{Math.abs(r.prev_arp - r.arp).toFixed(1)}</span>}</span> }, { key: "solv", label: "SoLV", numeric: true, render: (r) => r.solv != null ? `${r.solv}%` : "–" }, { key: "top3", label: "Top-3 points", numeric: true, render: (r) => fmt(r.top3) }, { key: "id", label: "", render: (r) => <button className="text-xs text-bad" onClick={async () => { await api("/api/gmb-groups", { method: "PATCH", body: { id: sel, remove: [r.id] } }); detail.reload(); groups.reload(); }}>remove</button> }]} /></Card>
          </>}
        </div>
      </div>
    </Page>
  );
}
