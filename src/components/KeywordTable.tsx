"use client";
import { useState, type ReactNode } from "react";
import { DataTable, type Column } from "./DataTable";
import { fmt, money } from "./ui";
import { KeywordActions } from "./KeywordActions";

export type KwLike = { keyword: string; volume?: number | null; cpc?: number | null; kd?: number | null; intent?: string | null; competition?: number | null; trend?: { year: number; month: number; search_volume: number }[] | null; mom?: number | null; tags?: string[]; word_count?: number; [k: string]: unknown };

export function Sparkline({ trend }: { trend?: KwLike["trend"] }) {
  if (!trend || trend.length < 2) return <span className="text-muted">–</span>;
  const pts = [...trend].sort((a, b) => a.year - b.year || a.month - b.month).slice(-12).map((t) => t.search_volume);
  const max = Math.max(...pts, 1);
  const w = 60, h = 18;
  const d = pts.map((v, i) => `${(i / (pts.length - 1)) * w},${h - (v / max) * h}`).join(" ");
  return <svg width={w} height={h} className="inline-block"><polyline points={d} fill="none" stroke="#0f766e" strokeWidth="1.5" /></svg>;
}

export function KdBadge({ kd }: { kd?: number | null }) {
  if (kd === null || kd === undefined) return <span className="text-muted">–</span>;
  const c = kd >= 70 ? "bg-red-100 text-red-800" : kd >= 40 ? "bg-amber-100 text-amber-800" : "bg-green-100 text-green-800";
  return <span className={`badge ${c}`}>{kd}</span>;
}

export function IntentBadge({ intent }: { intent?: string | null }) {
  if (!intent) return <span className="text-muted">–</span>;
  const map: Record<string, string> = { informational: "bg-blue-100 text-blue-800", commercial: "bg-purple-100 text-purple-800", transactional: "bg-green-100 text-green-800", navigational: "bg-gray-100 text-gray-800" };
  return <span className={`badge ${map[intent] ?? ""}`}>{intent.slice(0, 1).toUpperCase()}<span className="hidden xl:inline">{intent.slice(1)}</span></span>;
}

export function kwColumns<T extends KwLike>(extra: Column<T>[] = [], opts: { noTags?: boolean } = {}): Column<T>[] {
  const cols: Column<T>[] = [
    { key: "keyword", label: "Keyword", render: (r) => <span className="font-medium">{r.keyword}</span> },
    { key: "volume", label: "Volume", numeric: true, render: (r) => fmt(r.volume) },
    { key: "trend", label: "Trend", render: (r) => <Sparkline trend={r.trend} />, sortValue: (r) => r.mom ?? null },
    { key: "mom", label: "MoM", numeric: true, render: (r) => r.mom == null ? "–" : <span className={r.mom > 0 ? "text-ok" : r.mom < 0 ? "text-bad" : ""}>{(r.mom * 100).toFixed(0)}%</span>, csv: (r) => r.mom },
    { key: "kd", label: "KD", numeric: true, render: (r) => <KdBadge kd={r.kd} /> },
    { key: "cpc", label: "CPC", numeric: true, render: (r) => money(r.cpc, 2) },
    { key: "intent", label: "Intent", render: (r) => <IntentBadge intent={r.intent} /> },
    { key: "competition", label: "Comp.", numeric: true, render: (r) => r.competition == null ? "–" : Number(r.competition).toFixed(2) },
  ];
  if (!opts.noTags) cols.push({ key: "tags", label: "Tags", render: (r) => (r.tags ?? []).map((t) => <span key={t} className="badge mr-1">{t}</span>), csv: (r) => (r.tags ?? []).join(", ") });
  return [...cols, ...extra];
}

type FState = { vmin: string; vmax: string; kdmin: string; kdmax: string; cpcmin: string; cpcmax: string; intent: string; wc: string; tag: string };
function F({ k, ph, w = "!w-20", f, setF }: { k: keyof FState; ph: string; w?: string; f: FState; setF: (f: FState) => void }) {
  return <input className={`input !py-1 !text-xs ${w}`} placeholder={ph} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />;
}

/** Keyword table with metric filters and selection → KeywordActions. */
export function KeywordTable<T extends KwLike>({ rows, extraColumns, csvName, toolbar, rowKey, extraActions }: { rows: T[]; extraColumns?: Column<T>[]; csvName?: string; toolbar?: ReactNode; rowKey?: (r: T) => string | number; extraActions?: (selected: T[]) => ReactNode }) {
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const [f, setF] = useState<FState>({ vmin: "", vmax: "", kdmin: "", kdmax: "", cpcmin: "", cpcmax: "", intent: "", wc: "", tag: "" });
  const num = (v: string) => (v === "" ? null : Number(v));
  const filtered = rows.filter((r) => {
    const vmin = num(f.vmin), vmax = num(f.vmax), kdmin = num(f.kdmin), kdmax = num(f.kdmax), cmin = num(f.cpcmin), cmax = num(f.cpcmax), wc = num(f.wc);
    if (vmin != null && (r.volume ?? -1) < vmin) return false;
    if (vmax != null && (r.volume ?? Infinity) > vmax) return false;
    if (kdmin != null && (r.kd ?? -1) < kdmin) return false;
    if (kdmax != null && (r.kd ?? Infinity) > kdmax) return false;
    if (cmin != null && (r.cpc ?? -1) < cmin) return false;
    if (cmax != null && (r.cpc ?? Infinity) > cmax) return false;
    if (f.intent && r.intent !== f.intent) return false;
    if (wc != null && (r.word_count ?? r.keyword.split(/\s+/).length) < wc) return false;
    if (f.tag && !(r.tags ?? []).some((t) => t.toLowerCase().includes(f.tag.toLowerCase()))) return false;
    return true;
  });
  const key = rowKey ?? ((r: T) => r.keyword);
  const selectedRows = filtered.filter((r) => sel.has(key(r)));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 mb-2 text-xs">
        <span className="text-muted">Volume</span><F f={f} setF={setF} k="vmin" ph="min" /><F f={f} setF={setF} k="vmax" ph="max" />
        <span className="text-muted ml-2">KD</span><F f={f} setF={setF} k="kdmin" ph="min" w="!w-14" /><F f={f} setF={setF} k="kdmax" ph="max" w="!w-14" />
        <span className="text-muted ml-2">CPC</span><F f={f} setF={setF} k="cpcmin" ph="min" w="!w-14" /><F f={f} setF={setF} k="cpcmax" ph="max" w="!w-14" />
        <select className="input !py-1 !text-xs !w-auto ml-2" value={f.intent} onChange={(e) => setF({ ...f, intent: e.target.value })}><option value="">Any intent</option><option value="informational">Informational</option><option value="commercial">Commercial</option><option value="transactional">Transactional</option><option value="navigational">Navigational</option></select>
        <span className="text-muted ml-2">Min words</span><F f={f} setF={setF} k="wc" ph="e.g. 3" w="!w-14" />
        <F f={f} setF={setF} k="tag" ph="tag" w="!w-20 ml-2" />
      </div>
      {(selectedRows.length > 0) && <div className="card py-2 mb-2 flex flex-wrap items-center gap-3"><KeywordActions keywords={selectedRows.map((r) => ({ keyword: r.keyword, volume: r.volume, cpc: r.cpc, kd: r.kd, intent: r.intent, competition: r.competition, trend: r.trend, tags: r.tags }))} />{extraActions?.(selectedRows)}</div>}
      <DataTable rows={filtered} columns={kwColumns<T>(extraColumns)} rowKey={(r) => key(r)} selectable selected={sel} onSelect={setSel} csvName={csvName ?? "keywords.csv"} toolbar={toolbar} defaultSort={{ key: "volume", dir: "desc" }} />
    </div>
  );
}
