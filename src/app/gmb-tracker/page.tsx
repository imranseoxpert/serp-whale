"use client";
import Link from "next/link";
import { useState } from "react";
import { api, usePoll } from "@/components/api";
import { Page, Button, Spinner, Empty, Badge, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type T = { id: number; name: string; business_name: string; keywords: { keyword: string }[]; grid: number; runs: number; last_status: string | null; progress: string | null; last_run_at: string | null; arp: number | null; solv: number | null; schedule_days: number; tags: string[]; group_id: number | null };

export default function GmbList() {
  const { data, loading, reload } = usePoll<T[]>("/api/gmb-tracker", (d) => !!d?.some((t) => t.last_status === "running"), 5000);
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  if (loading && !data) return <Spinner />;
  return (
    <Page title="GMB Rank Tracker" desc="Google Maps grid rank tracking: square, circle or custom polygon grids, competitor insights at every point, Share of Local Voice, scheduled scans and client-ready reports." actions={<Link href="/gmb-tracker/new" className="btn btn-primary">New report</Link>}>
      {sel.size > 0 && <div className="card py-2 mb-2 flex gap-2 items-center text-sm"><span>{sel.size} selected</span><Button size="sm" onClick={async () => { for (const id of sel) { try { await api(`/api/gmb-tracker/${id}`, { body: {} }); } catch {} } reload(); }}>Run now</Button><Button size="sm" onClick={async () => { const g = prompt("Group id to add to (see GMB Report Groups)"); if (g) { await api("/api/gmb-groups", { method: "PATCH", body: { id: Number(g), add: Array.from(sel) } }); reload(); } }}>Add to group</Button><Button size="sm" variant="danger" onClick={async () => { if (!confirm("Delete selected reports?")) return; for (const id of sel) await api(`/api/gmb-tracker/${id}`, { method: "DELETE" }); setSel(new Set()); reload(); }}>Delete</Button></div>}
      {!data?.length ? <Empty>No Maps reports yet. <Link className="underline" href="/gmb-tracker/new">Create one</Link>.</Empty> : <DataTable rows={data} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} columns={[
        { key: "name", label: "Report", render: (t) => <div><Link href={`/gmb-tracker/${t.id}`} className="font-medium hover:underline">{t.name}</Link><div className="text-xs text-muted">{t.business_name}{t.tags.length ? " · " + t.tags.join(", ") : ""}</div></div> },
        { key: "keywords", label: "Keywords", numeric: true, render: (t) => t.keywords.length, sortValue: (t) => t.keywords.length },
        { key: "grid", label: "Grid points", numeric: true },
        { key: "arp", label: "Avg rank", numeric: true, render: (t) => t.arp ?? "–" },
        { key: "solv", label: "SoLV", numeric: true, render: (t) => t.solv != null ? `${t.solv}%` : "–" },
        { key: "runs", label: "Runs", numeric: true },
        { key: "last_status", label: "Status", render: (t) => t.last_status === "running" ? <Badge tone="warn">running {t.progress}</Badge> : t.last_status ? <Badge tone="ok">{t.last_status}</Badge> : <Badge>never run</Badge> },
        { key: "schedule_days", label: "Schedule", render: (t) => t.schedule_days ? `every ${t.schedule_days}d` : "on demand" },
        { key: "last_run_at", label: "Last run", render: (t) => <span className="text-xs text-muted">{t.last_run_at ?? "–"}</span> },
      ]} />}
      <div className="text-xs text-muted mt-3">Pricing: each grid point × keyword is one Google Maps SERP request ($0.002 live, $0.0006 standard queue). {fmt(data?.reduce((s, t) => s + t.grid * t.keywords.length, 0))} requests across all reports per full run.</div>
    </Page>
  );
}
