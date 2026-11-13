"use client";
import Link from "next/link";
import { useState } from "react";
import { api, usePoll } from "@/components/api";
import { Page, Button, Spinner, Empty, Stat, fmt, Badge } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type T = { id: number; name: string; domain: string; location_name: string; device: string; keywords: number; runs: number; last_run_at: string | null; last_status: string | null; progress: string | null; avg_position: number | null; top10: number; schedule_days: number; tags: string[]; mode: string };

export default function RankTrackers() {
  const { data, loading, reload } = usePoll<T[]>("/api/rank-tracker", (d) => !!d?.some((t) => t.last_status === "running"), 5000);
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const [busy, setBusy] = useState(false);
  const runSel = async () => { setBusy(true); for (const id of sel) { try { await api(`/api/rank-tracker/${id}/run`, { body: {} }); } catch {} } setBusy(false); reload(); };
  const delSel = async () => { if (!confirm(`Delete ${sel.size} tracker(s) and all their history?`)) return; for (const id of sel) await api(`/api/rank-tracker/${id}`, { method: "DELETE" }); setSel(new Set()); reload(); };
  if (loading && !data) return <Spinner />;
  const avg = data?.length ? data.filter((t) => t.avg_position).reduce((s, t) => s + (t.avg_position ?? 0), 0) / Math.max(1, data.filter((t) => t.avg_position).length) : null;
  return (
    <Page title="Organic Rank Tracker" desc="Unlimited keywords on Google or Bing, desktop or mobile, any location. SERP features, Local Pack, PAA citations, pixels-from-top, competitors, scheduling, exports and client reports." actions={<Link href="/rank-tracker/new" className="btn btn-primary">New tracker</Link>}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Stat label="Trackers" value={fmt(data?.length)} /><Stat label="Keywords tracked" value={fmt(data?.reduce((s, t) => s + t.keywords, 0))} /><Stat label="Average position" value={avg ? avg.toFixed(1) : "–"} /><Stat label="Keywords in top 10" value={fmt(data?.reduce((s, t) => s + t.top10, 0))} />
      </div>
      {sel.size > 0 && <div className="card py-2 mb-2 flex gap-2 items-center text-sm"><span>{sel.size} selected</span><Button size="sm" loading={busy} onClick={runSel}>Run now</Button><Button size="sm" variant="danger" onClick={delSel}>Delete</Button></div>}
      {!data?.length ? <Empty>No trackers yet. <Link className="underline" href="/rank-tracker/new">Create your first tracker</Link>.</Empty> : (
        <DataTable rows={data} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} searchable columns={[
          { key: "name", label: "Tracker", render: (t) => <div><Link href={`/rank-tracker/${t.id}`} className="font-medium hover:underline">{t.name}</Link><div className="text-xs text-muted">{t.domain} · {t.location_name} · {t.device}{t.tags.length ? " · " + t.tags.join(", ") : ""}</div></div> },
          { key: "keywords", label: "Keywords", numeric: true },
          { key: "avg_position", label: "Avg pos", numeric: true, render: (t) => t.avg_position ?? "–" },
          { key: "top10", label: "Top 10", numeric: true },
          { key: "runs", label: "Runs", numeric: true },
          { key: "last_status", label: "Status", render: (t) => t.last_status === "running" ? <Badge tone="warn">running {t.progress}</Badge> : t.last_status ? <Badge tone="ok">{t.last_status}</Badge> : <Badge>never run</Badge> },
          { key: "schedule_days", label: "Schedule", render: (t) => t.schedule_days ? `every ${t.schedule_days}d` : "on demand" },
          { key: "last_run_at", label: "Last run", render: (t) => <span className="text-xs text-muted">{t.last_run_at ?? "–"}</span> },
          { key: "mode", label: "Source" },
        ]} />
      )}
    </Page>
  );
}
