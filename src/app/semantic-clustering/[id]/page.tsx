"use client";
import { use, useState } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Button, Field, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { api } from "@/components/api";

type Cluster = { id: number; primary: string; size: number; volume: number; members: { keyword: string; similarity: number; volume: number | null }[] };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, reload } = useReport<Cluster>(id, "cluster");
  const [t, setT] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <Spinner />;
  const cfg = data.config as { threshold: number };
  const re = async () => { setBusy(true); try { await api(`/api/semantic-clustering/${id}`, { body: { threshold: t ?? cfg.threshold } }); reload(); } finally { setBusy(false); } };
  return (
    <Page title={data.name} desc={`threshold ${cfg.threshold}`}>
      <ReportHeader r={data} />
      <div className="card mb-4 flex items-end gap-3"><Field label="Threshold"><input className="input !w-24" type="number" step={0.01} value={t ?? cfg.threshold} onChange={(e) => setT(Number(e.target.value))} /></Field><Button variant="primary" loading={busy} onClick={re}>Re-cluster (instant, embeddings cached)</Button></div>
      <Card><DataTable rows={data.items} rowKey={(r) => r.id} csvName={`${data.name}.csv`} defaultSort={{ key: "size", dir: "desc" }} columns={[{ key: "primary", label: "Cluster", render: (r) => <span className="font-medium">{r.primary}</span> }, { key: "size", label: "Keywords", numeric: true }, { key: "volume", label: "Volume", numeric: true, render: (r) => fmt(r.volume) }, { key: "members", label: "Members", render: (r) => <div className="text-xs">{r.members.map((m) => <span key={m.keyword} className="inline-block mr-2 mb-0.5">{m.keyword} <span className="text-muted">({m.similarity})</span></span>)}</div>, csv: (r) => r.members.map((m) => m.keyword).join(" | ") }]} /></Card>
    </Page>
  );
}
