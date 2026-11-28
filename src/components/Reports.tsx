"use client";
import Link from "next/link";
import { useState } from "react";
import { api, useApi, usePoll } from "./api";
import { Button, Badge, Spinner, Empty, Pre, Collapsible, money } from "./ui";
import { Trash2, RefreshCw } from "lucide-react";

export type ReportRow = { id: number; tool: string; name: string; status: string; progress: number; total: number; cost: number; created_at: string; config: Record<string, unknown>; summary: Record<string, unknown>; tags: string[]; error: string | null };
export type ReportDetail<T = Record<string, unknown>> = ReportRow & { log: string; items: (T & { _id: number; _key: string | null })[] };

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={status === "done" ? "ok" : status === "error" ? "bad" : status === "running" ? "warn" : undefined}>{status}</Badge>;
}

export function ReportsIndex({ tool, basePath, summaryCols, refreshKey }: { tool: string; basePath: string; summaryCols?: { label: string; value: (r: ReportRow) => React.ReactNode }[]; refreshKey?: number }) {
  const { data, loading, reload } = usePoll<ReportRow[]>(`/api/reports?tool=${tool}`, (d) => !!d?.some((r) => r.status === "running" || r.status === "pending"), 4000);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const ws = useApi<{ id: number; name: string }[]>("/api/workspaces");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useState(() => { refreshKey; });
  if (loading && !data) return <Spinner />;
  if (!data?.length) return <Empty>No reports yet in this workspace. Create one above.</Empty>;
  const move = async () => {
    const to = prompt("Move selected to workspace id:\n" + (ws.data ?? []).map((w) => `${w.id}: ${w.name}`).join("\n"));
    if (!to) return;
    await api("/api/workspaces/move", { body: { table: "reports", ids: Array.from(sel), to: Number(to) } });
    setSel(new Set()); reload();
  };
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <button className="btn btn-sm" onClick={reload}><RefreshCw size={12} /> Refresh</button>
        {sel.size > 0 && <><Button size="sm" onClick={move}>Move {sel.size} to workspace</Button><Button size="sm" variant="danger" onClick={async () => { if (!confirm(`Delete ${sel.size} report(s)?`)) return; for (const id of sel) await api(`/api/reports/${id}`, { method: "DELETE" }); setSel(new Set()); reload(); }}>Delete</Button></>}
      </div>
      <div className="overflow-auto border border-line rounded-md">
        <table className="table">
          <thead><tr><th className="w-6"></th><th>Name</th><th>Status</th><th>Progress</th>{summaryCols?.map((c) => <th key={c.label}>{c.label}</th>)}<th className="num">Cost</th><th>Created</th><th></th></tr></thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" checked={sel.has(r.id)} onChange={() => { const s = new Set(sel); if (s.has(r.id)) s.delete(r.id); else s.add(r.id); setSel(s); }} /></td>
                <td><Link href={`${basePath}/${r.id}`} className="font-medium hover:underline">{r.name}</Link>{r.tags?.length ? <span className="ml-2">{r.tags.map((t) => <span key={t} className="badge mr-1">{t}</span>)}</span> : null}{r.error && <div className="text-xs text-bad truncate max-w-md">{r.error}</div>}</td>
                <td><StatusBadge status={r.status} /></td>
                <td className="text-xs text-muted">{r.total ? `${r.progress}/${r.total}` : "–"}</td>
                {summaryCols?.map((c) => <td key={c.label}>{c.value(r)}</td>)}
                <td className="num">{money(r.cost, 3)}</td>
                <td className="text-xs text-muted whitespace-nowrap">{r.created_at}</td>
                <td><button className="text-muted hover:text-bad" title="Delete" onClick={async () => { if (confirm("Delete this report?")) { await api(`/api/reports/${r.id}`, { method: "DELETE" }); reload(); } }}><Trash2 size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function useReportKinds<K extends Record<string, unknown>>(id: string | number, kinds: string[], intervalMs = 3000) {
  const url = `/api/reports/${id}?kinds=${kinds.join(",")}`;
  return usePoll<ReportDetail & { byKind: { [P in keyof K]: (K[P] & { _id: number; _key: string | null })[] } }>(url, (d) => !d || d.status === "running" || d.status === "pending", intervalMs);
}

export function useReport<T = Record<string, unknown>>(id: string | number, kind?: string) {
  const url = `/api/reports/${id}${kind ? `?kind=${kind}` : ""}`;
  return usePoll<ReportDetail<T>>(url, (d) => !d || d.status === "running" || d.status === "pending", 3000);
}

export function ReportHeader({ r, onCancel }: { r: ReportRow & { log?: string }; onCancel?: () => void }) {
  return (
    <div className="card mb-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <StatusBadge status={r.status} />
        {r.total > 0 && <span className="text-muted">{r.progress}/{r.total}</span>}
        {r.total > 0 && r.status === "running" && <div className="w-40 h-2 bg-gray-200 rounded overflow-hidden"><div className="h-full bg-brand" style={{ width: `${Math.min(100, (100 * r.progress) / Math.max(1, r.total))}%` }} /></div>}
        <span className="text-muted">Cost {money(r.cost, 3)}</span>
        <span className="text-muted">{r.created_at}</span>
        {r.status === "running" && onCancel && <Button size="sm" onClick={onCancel}>Stop</Button>}
      </div>
      {r.error && <div className="text-bad text-sm mt-2">{r.error}</div>}
      {r.log && <div className="mt-2"><Collapsible title="View log"><Pre>{r.log}</Pre></Collapsible></div>}
    </div>
  );
}
