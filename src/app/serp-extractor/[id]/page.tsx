"use client";
import { use, useState } from "react";
import { useReportKinds, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Button, Field, fmt, money } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { KeywordActions } from "@/components/KeywordActions";
import { Sparkline, KdBadge, IntentBadge } from "@/components/KeywordTable";
import { api } from "@/components/api";
import { Eye } from "lucide-react";

type Serp = { keyword: string; features: string[]; count: number; check_url?: string; items: { position: number; url: string; domain: string; title: string | null }[]; error?: string };
type UrlM = { url: string; domain: string; page_rank: number | null; domain_rank: number | null; backlinks: number | null; referring_domains: number | null; traffic: number | null; keywords: number | null };
type Met = { keyword: string; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; trend: { year: number; month: number; search_volume: number }[] | null };
type Range = { from: string; to: string };
const METRIC_KEYS: (keyof UrlM)[] = ["page_rank", "domain_rank", "backlinks", "referring_domains", "traffic", "keywords"];
const LABELS: Record<string, string> = { page_rank: "PR", domain_rank: "DR", backlinks: "Backlinks", referring_domains: "RD", traffic: "Traffic", keywords: "Keywords" };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, reload } = useReportKinds<{ serp: Serp; url: UrlM; metrics: Met }>(id, ["serp", "url", "metrics"]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const [cond, setCond] = useState<"and" | "or">("and");
  const [minResults, setMinResults] = useState(1);
  const [ranges, setRanges] = useState<Record<string, Range>>(Object.fromEntries(METRIC_KEYS.map((k) => [k, { from: "", to: "" }])));
  if (!data) return <Spinner />;
  const serps = data.byKind.serp ?? [];
  const umap = new Map((data.byKind.url ?? []).map((u) => [u.url, u]));
  const mmap = new Map((data.byKind.metrics ?? []).map((m) => [m.keyword, m]));
  const active = METRIC_KEYS.filter((k) => ranges[k].from !== "" || ranges[k].to !== "");
  const inRange = (k: keyof UrlM, v: number | null | undefined) => v != null && v >= (ranges[k].from === "" ? -Infinity : Number(ranges[k].from)) && v <= (ranges[k].to === "" ? Infinity : Number(ranges[k].to));
  const matchItem = (u?: UrlM) => { if (!u || !active.length) return false; const checks = active.map((k) => inRange(k, u[k] as number | null)); return cond === "and" ? checks.every(Boolean) : checks.some(Boolean); };
  const rows = serps.map((s) => ({ ...s, matches: s.items.filter((i) => matchItem(umap.get(i.url))).length, m: mmap.get(s.keyword) })).filter((r) => !active.length || r.matches >= minResults);
  const selRows = rows.filter((r) => sel.has(r.keyword));
  const analyze = async (keywords?: string[]) => { const n = (keywords ? serps.filter((s) => keywords.includes(s.keyword)) : serps).reduce((a, s) => a + s.items.length, 0); if (!confirm(`Analyze ${n} URLs (backlinks + traffic)? About $${(n * 0.0003).toFixed(3)}.`)) return; setBusy(true); try { await api(`/api/serp-extractor/${id}`, { body: { action: "analyze", keywords, backlinks: true, traffic: true } }); reload(); } finally { setBusy(false); } };
  const metrics = async (keywords?: string[]) => { if (!confirm(`Check keyword metrics for ${keywords?.length ?? serps.length} keywords?`)) return; setBusy(true); try { await api(`/api/serp-extractor/${id}`, { body: { action: "metrics", keywords } }); reload(); } finally { setBusy(false); } };
  return (
    <Page title={data.name} desc={`${data.config.location_name} · ${data.config.device} · depth ${data.config.depth}`} actions={<><Button loading={busy} onClick={() => analyze()}>Analyze all SERPs</Button><Button loading={busy} onClick={() => metrics()}>Check keyword metrics</Button></>}>
      <ReportHeader r={data} onCancel={async () => { await api(`/api/reports/${id}`, { method: "PATCH", body: { cancel: true } }); reload(); }} />
      <Card className="mb-4" title="SERP item filter">
        <div className="flex flex-wrap items-end gap-3 text-xs">
          <Field label="Condition"><select className="input !w-auto" value={cond} onChange={(e) => setCond(e.target.value as "and" | "or")}><option value="and">AND (all ranges)</option><option value="or">OR (any range)</option></select></Field>
          <Field label="Min. matching results"><input className="input !w-20" type="number" min={1} value={minResults} onChange={(e) => setMinResults(Number(e.target.value))} /></Field>
          {METRIC_KEYS.map((k) => <Field key={k} label={LABELS[k]}><div className="flex gap-1"><input className="input !w-20" placeholder="from" value={ranges[k].from} onChange={(e) => setRanges({ ...ranges, [k]: { ...ranges[k], from: e.target.value } })} /><input className="input !w-20" placeholder="to" value={ranges[k].to} onChange={(e) => setRanges({ ...ranges, [k]: { ...ranges[k], to: e.target.value } })} /></div></Field>)}
        </div>
        <div className="text-xs text-muted mt-2">Empty bounds are ignored. Keywords with at least “min. matching results” SERP items inside the ranges are kept; matching rows are highlighted. Run “Analyze” first.</div>
      </Card>
      {selRows.length > 0 && <div className="card py-2 mb-2 flex flex-wrap items-center gap-3"><KeywordActions keywords={selRows.map((r) => ({ keyword: r.keyword, volume: r.m?.volume, cpc: r.m?.cpc, kd: r.m?.kd, intent: r.m?.intent }))} /><Button size="sm" loading={busy} onClick={() => analyze(selRows.map((r) => r.keyword))}>Analyze SERP (selected)</Button><Button size="sm" loading={busy} onClick={() => metrics(selRows.map((r) => r.keyword))}>Check metrics (selected)</Button></div>}
      <Card>
        <DataTable rows={rows} rowKey={(r) => r.keyword} selectable selected={sel} onSelect={setSel} csvName={`${data.name}.csv`} columns={[
          { key: "keyword", label: "Keyword", render: (r) => <div className="flex items-center gap-1"><button className="text-muted hover:text-ink" onClick={() => { const s = new Set(open); if (s.has(r.keyword)) s.delete(r.keyword); else s.add(r.keyword); setOpen(s); }}><Eye size={13} /></button><span className="font-medium">{r.keyword}</span>{r.error && <span className="badge badge-bad">{r.error}</span>}</div> },
          { key: "volume", label: "Volume", numeric: true, render: (r) => fmt(r.m?.volume), sortValue: (r) => r.m?.volume ?? null, csv: (r) => r.m?.volume },
          { key: "trend", label: "Trend", render: (r) => <Sparkline trend={r.m?.trend} />, csv: () => "" },
          { key: "kd", label: "KD", numeric: true, render: (r) => <KdBadge kd={r.m?.kd} />, sortValue: (r) => r.m?.kd ?? null, csv: (r) => r.m?.kd },
          { key: "cpc", label: "CPC", numeric: true, render: (r) => money(r.m?.cpc, 2), sortValue: (r) => r.m?.cpc ?? null, csv: (r) => r.m?.cpc },
          { key: "intent", label: "Intent", render: (r) => <IntentBadge intent={r.m?.intent} />, csv: (r) => r.m?.intent },
          { key: "count", label: "Results", numeric: true },
          { key: "matches", label: "Matches", numeric: true },
          { key: "features", label: "SERP features", render: (r) => <span className="text-xs text-muted">{(r.features ?? []).filter((f) => f !== "organic").join(", ")}</span>, csv: (r) => (r.features ?? []).join("|") },
          { key: "items", label: "", render: (r) => open.has(r.keyword) ? <table className="table text-xs w-[900px]"><thead><tr><th>Pos</th><th>Page</th><th className="num">PR</th><th className="num">DR</th><th className="num">Backlinks</th><th className="num">RD</th><th className="num">Traffic</th><th className="num">Keywords</th></tr></thead><tbody>{r.items.map((it) => { const u = umap.get(it.url); const hit = matchItem(u); const cell = (k: keyof UrlM) => <td key={k} className={`num ${inRange(k, u?.[k] as number | null) ? "text-ok font-medium" : ""}`}>{fmt(u?.[k])}</td>; return <tr key={it.url} className={hit ? "bg-teal-50" : ""}><td>{it.position}</td><td><a className="text-brand" href={it.url} target="_blank" rel="noreferrer">{it.title || it.url}</a><div className="text-muted">{it.url}</div></td>{METRIC_KEYS.map(cell)}</tr>; })}</tbody></table> : null, csv: (r) => r.items.map((i) => `${i.position}. ${i.url}`).join(" | ") },
        ]} />
      </Card>
    </Page>
  );
}
