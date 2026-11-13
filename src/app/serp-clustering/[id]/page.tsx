"use client";
import { use, useState } from "react";
import { useReportKinds, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Button, Field, Tabs, fmt, Modal, Stat } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { KeywordActions } from "@/components/KeywordActions";
import { api } from "@/components/api";

type Member = { keyword: string; intersections: number; volume: number | null; cpc: number | null; intent: string | null; reused?: boolean; isNew?: boolean; run?: number; rank?: { position: number; url: string } | null };
type Cluster = { id: number; primary: string; size: number; volume: number; members: Member[]; ranked?: number; avg_rank?: number | null; best_rank?: number | null; ranked_urls?: string[] };
type Un = { keyword: string; volume: number | null; rank?: { position: number } | null };
type Serp = { keyword: string; items: { position: number; url: string; domain: string; title: string | null }[]; reused_from?: string | null };
type UrlM = { url: string; domain: string; page_rank: number | null; domain_rank: number | null; backlinks: number | null; referring_domains: number | null; traffic: number | null; keywords: number | null };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, reload } = useReportKinds<{ cluster: Cluster; unclustered: Un; serp: Serp; url: UrlM }>(id, ["cluster", "unclustered", "serp", "url"]);
  const [tab, setTab] = useState("clusters");
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [algo, setAlgo] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [serpKw, setSerpKw] = useState<string | null>(null);
  if (!data) return <Spinner />;
  const clusters = data.byKind.cluster ?? [];
  const unclustered = data.byKind.unclustered ?? [];
  const serps = data.byKind.serp ?? [];
  const urlMetrics = data.byKind.url ?? [];
  const umap = new Map(urlMetrics.map((u) => [u.url, u]));
  const cfg = data.config as { threshold: number; algo: string; strategy: string; target_domain?: string; location_name: string; mode?: string };
  const re = async () => { setBusy(true); try { await api(`/api/serp-clustering/${id}`, { body: { action: "recluster", threshold: threshold ?? cfg.threshold, algo: algo ?? cfg.algo, target_domain: target ?? cfg.target_domain } }); reload(); } finally { setBusy(false); } };
  const analyze = async () => { if (!confirm("Analyze top-10 URLs of every SERP (backlinks + traffic)? Roughly $0.02 per 100 URLs.")) return; setBusy(true); try { await api(`/api/serp-clustering/${id}`, { body: { action: "analyze", top: 10 } }); reload(); } finally { setBusy(false); } };
  const distribute = async () => { setBusy(true); try { await api(`/api/serp-clustering/${id}`, { body: { action: "distribute", keywords: addText.split(/\r?\n/).filter(Boolean).map((k) => ({ keyword: k })) } }); setAddOpen(false); setAddText(""); reload(); } finally { setBusy(false); } };
  const rankedClusters = clusters.filter((c) => (c.ranked ?? 0) > 0).length;
  const reusedCount = serps.filter((s) => s.reused_from).length;
  const serpOf = (kw: string) => { const s = serps.find((x) => x.keyword === kw); return s?.reused_from ? serps.find((x) => x.keyword === s.reused_from) : s; };
  return (
    <Page title={data.name} desc={`${cfg.location_name} · ${cfg.algo} · threshold ${cfg.threshold} · primary by ${cfg.strategy}${cfg.mode === "queue" ? " · queued SERPs" : ""}`} actions={<><Button onClick={() => setAddOpen(true)}>Add keywords & distribute</Button><Button onClick={analyze} loading={busy}>SERP analysis</Button></>}>
      <ReportHeader r={data} onCancel={async () => { await api(`/api/reports/${id}`, { method: "PATCH", body: { cancel: true } }); reload(); }} />
      {reusedCount > 0 && <div className="text-xs text-muted mb-2">{reusedCount} keyword(s) reused a word-order twin&apos;s SERP and are excluded from intersection averages.</div>}
      <div className="card mb-4 flex flex-wrap items-end gap-3">
        <Field label="Threshold"><input className="input !w-20" type="number" min={3} max={7} value={threshold ?? cfg.threshold} onChange={(e) => setThreshold(Number(e.target.value))} /></Field>
        <Field label="Algorithm"><select className="input !w-auto" value={algo ?? cfg.algo} onChange={(e) => setAlgo(e.target.value)}><option value="default">Default</option><option value="strict">Strict</option><option value="balanced">Balanced Strict</option></select></Field>
        <Field label="Target domain"><input className="input !w-48" value={target ?? cfg.target_domain ?? ""} onChange={(e) => setTarget(e.target.value)} placeholder="example.com" /></Field>
        <Button variant="primary" loading={busy} onClick={re}>Re-cluster (free, uses saved SERPs)</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
        <Stat label="Clusters" value={fmt(clusters.length)} /><Stat label="Clustered keywords" value={fmt(clusters.reduce((s, c) => s + c.size, 0))} /><Stat label="Unclustered" value={fmt(unclustered.length)} />
        {cfg.target_domain && <><Stat label="Clusters you rank in" value={fmt(rankedClusters)} /><Stat label="Clusters without rankings" value={fmt(clusters.length - rankedClusters)} /></>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "clusters", label: `Clusters (${clusters.length})` }, { id: "unclustered", label: `Unclustered (${unclustered.length})` }, { id: "urls", label: `SERP analysis (${urlMetrics.length})` }]} />
      {tab === "clusters" && <Card><DataTable rows={clusters} rowKey={(r) => r.id} csvName={`${data.name}-clusters.csv`} defaultSort={{ key: "volume", dir: "desc" }} columns={[
        { key: "primary", label: "Primary keyword", render: (c) => <button className="font-medium text-left hover:underline" onClick={() => setOpen(open === c.id ? null : c.id)}>{c.primary}</button> },
        { key: "size", label: "Keywords", numeric: true },
        { key: "volume", label: "Volume", numeric: true, render: (c) => fmt(c.volume) },
        { key: "avg_rank", label: "Avg rank", numeric: true, render: (c) => c.avg_rank != null ? c.avg_rank.toFixed(1) : "–" },
        { key: "best_rank", label: "Best rank", numeric: true, render: (c) => fmt(c.best_rank) },
        { key: "members", label: "Members", render: (c) => <div className="text-xs">{(open === c.id ? c.members : c.members.slice(0, 6)).map((m) => <div key={m.keyword} className="flex gap-2 items-center py-0.5"><button className="hover:underline" onClick={() => setSerpKw(m.keyword)}>{m.keyword}</button>{m.isNew && <span className="badge badge-brand">New · run {m.run}</span>}{m.reused && <span className="badge" title="No SERP bought for this keyword; reused its twin's SERP">Reused SERP</span>}<span className="text-muted ml-auto">{m.reused ? "–" : m.intersections}∩ · {fmt(m.volume)}{m.rank ? ` · #${m.rank.position}` : ""}</span></div>)}{c.members.length > 6 && open !== c.id && <button className="text-brand" onClick={() => setOpen(c.id)}>+{c.members.length - 6} more</button>}</div>, csv: (c) => c.members.map((m) => m.keyword).join(" | ") },
      ]} /></Card>}
      {tab === "unclustered" && <Card><UnclusteredTable rows={unclustered} onSerp={setSerpKw} /></Card>}
      {tab === "urls" && <Card>{urlMetrics.length === 0 ? <div className="text-muted text-sm">Run “SERP analysis” to fetch Page Rank, Domain Rank, backlinks, referring domains, traffic and keyword counts for ranking URLs.</div> : <DataTable rows={urlMetrics} rowKey={(r) => r.url} csvName={`${data.name}-urls.csv`} columns={[{ key: "url", label: "URL", render: (r) => <a className="text-brand text-xs" href={r.url} target="_blank" rel="noreferrer">{r.url}</a> }, { key: "page_rank", label: "PR", numeric: true }, { key: "domain_rank", label: "DR", numeric: true }, { key: "backlinks", label: "Backlinks", numeric: true, render: (r) => fmt(r.backlinks) }, { key: "referring_domains", label: "RD", numeric: true, render: (r) => fmt(r.referring_domains) }, { key: "traffic", label: "Traffic", numeric: true, render: (r) => fmt(r.traffic) }, { key: "keywords", label: "Keywords", numeric: true, render: (r) => fmt(r.keywords) }]} />}</Card>}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add keywords and distribute into existing clusters">
        <textarea className="input h-48 font-mono text-xs" value={addText} onChange={(e) => setAddText(e.target.value)} placeholder="one keyword per line" />
        <div className="mt-3"><Button variant="primary" loading={busy} onClick={distribute}>Fetch SERPs & distribute</Button></div>
      </Modal>
      <Modal open={!!serpKw} onClose={() => setSerpKw(null)} title={`SERP · ${serpKw}`} wide>
        {serpKw && (() => { const s = serpOf(serpKw); if (!s) return <div className="text-muted text-sm">No SERP bought for this keyword.</div>; return <table className="table text-xs"><thead><tr><th>#</th><th>Result</th><th>PR</th><th>DR</th><th>Backlinks</th><th>RD</th><th>Traffic</th></tr></thead><tbody>{s.items.map((it) => { const m = umap.get(it.url); const mine = cfg.target_domain && it.domain.endsWith(cfg.target_domain); return <tr key={it.url} className={mine ? "bg-green-50" : ""}><td>{it.position}</td><td><a className="text-brand" href={it.url} target="_blank" rel="noreferrer">{it.title || it.url}</a><div className="text-muted">{it.domain}</div></td><td>{m?.page_rank ?? "–"}</td><td>{m?.domain_rank ?? "–"}</td><td>{fmt(m?.backlinks)}</td><td>{fmt(m?.referring_domains)}</td><td>{fmt(m?.traffic)}</td></tr>; })}</tbody></table>; })()}
      </Modal>
    </Page>
  );
}

function UnclusteredTable({ rows, onSerp }: { rows: Un[]; onSerp: (k: string) => void }) {
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const s = rows.filter((r) => sel.has(r.keyword));
  return <>{s.length > 0 && <div className="mb-2"><KeywordActions keywords={s.map((r) => ({ keyword: r.keyword, volume: r.volume }))} /></div>}<DataTable rows={rows} rowKey={(r) => r.keyword} selectable selected={sel} onSelect={setSel} columns={[{ key: "keyword", label: "Keyword", render: (r) => <button className="hover:underline" onClick={() => onSerp(r.keyword)}>{r.keyword}</button> }, { key: "volume", label: "Volume", numeric: true, render: (r) => fmt(r.volume) }, { key: "rank", label: "Your rank", numeric: true, render: (r) => r.rank ? `#${r.rank.position}` : "–" }]} /></>;
}
