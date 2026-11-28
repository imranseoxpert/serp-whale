"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, fmt, money, Button, Field } from "@/components/ui";
import { DomainForm } from "@/components/DomainForm";
import { KeywordTable, type KwLike } from "@/components/KeywordTable";
import { DataTable } from "@/components/DataTable";
import type { Loc } from "@/components/pickers";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar } from "recharts";

type Ov = { target: string; organic: Record<string, number>; paid: Record<string, number>; history: { year: number; month: number; organic: Record<string, number>; paid: Record<string, number> }[]; cost: number };
type KwRow = KwLike & { position: number | null; prev_position: number | null; url: string | null; etv: number | null; type: string; serp_features: string[] };

export default function Traffic() {
  const [q, setQ] = useState<{ target: string; loc: Loc | null; lang: string } | null>(null);
  const [tab, setTab] = useState("overview");
  const [ov, setOv] = useState<Ov | null>(null);
  const [kws, setKws] = useState<{ rows: KwRow[]; total: number } | null>(null);
  const [pages, setPages] = useState<Record<string, unknown>[] | null>(null);
  const [comps, setComps] = useState<Record<string, unknown>[] | null>(null);
  const [subs, setSubs] = useState<Record<string, unknown>[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kwFilter, setKwFilter] = useState({ posMax: "", word: "", type: "" });
  // The request is built from `qq` (the search being run), never from `q`: on the first Analyze, `q` is still null
  // because setQ has not re-rendered yet.
  const load = async (section: string, qq = q) => {
    if (!qq) return; setBusy(true); setErr(null);
    try {
      const b = { target: qq.target, section, location_code: qq.loc?.location_code, language_code: qq.lang };
      if (section === "overview") setOv(await api<Ov>("/api/traffic-analytics", { body: b }));
      if (section === "keywords") {
        const filters: unknown[] = [];
        if (kwFilter.posMax) filters.push(["ranked_serp_element.serp_item.rank_absolute", "<=", Number(kwFilter.posMax)]);
        if (kwFilter.word) { if (filters.length) filters.push("and"); filters.push(["keyword_data.keyword", "like", `%${kwFilter.word}%`]); }
        setKws(await api("/api/traffic-analytics", { body: { ...b, limit: 1000, filters: filters.length ? filters : undefined, item_types: kwFilter.type ? [kwFilter.type] : undefined } }));
      }
      if (section === "pages") setPages((await api<{ rows: Record<string, unknown>[] }>("/api/traffic-analytics", { body: b })).rows);
      if (section === "competitors") setComps((await api<{ rows: Record<string, unknown>[] }>("/api/traffic-analytics", { body: b })).rows);
      if (section === "subdomains") setSubs((await api<{ rows: Record<string, unknown>[] }>("/api/traffic-analytics", { body: b })).rows);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const submit = (v: { target: string; loc: Loc | null; lang: string }) => { setQ(v); setOv(null); setKws(null); setPages(null); setComps(null); setSubs(null); setTab("overview"); load("overview", v); };
  const switchTab = (t: string) => { setTab(t); if (t === "keywords" && !kws) load("keywords"); if (t === "pages" && !pages) load("pages"); if (t === "competitors" && !comps) load("competitors"); if (t === "subdomains" && !subs) load("subdomains"); };
  const o = ov?.organic ?? {};
  const hist = (ov?.history ?? []).slice().sort((a, b) => a.year - b.year || a.month - b.month).map((h) => ({ m: `${h.year}-${String(h.month).padStart(2, "0")}`, traffic: Math.round(h.organic.etv ?? 0), keywords: h.organic.count ?? 0, paid: Math.round(h.paid.etv ?? 0) }));
  const dist = [["1", o.pos_1], ["2–3", o.pos_2_3], ["4–10", o.pos_4_10], ["11–20", o.pos_11_20], ["21–30", o.pos_21_30], ["31–40", o.pos_31_40], ["41–50", o.pos_41_50], ["51–100", (o.pos_51_60 ?? 0) + (o.pos_61_70 ?? 0) + (o.pos_71_80 ?? 0) + (o.pos_81_90 ?? 0) + (o.pos_91_100 ?? 0)]].map(([b, v]) => ({ bucket: b, count: v ?? 0 }));
  return (
    <Page title="Traffic Analytics" desc="Estimated organic traffic, ranking keywords, best pages, subdomains, competitors and 12-month growth for any domain (DataForSEO Labs).">
      <DomainForm onSubmit={submit} busy={busy && !ov} error={err} />
      {q && (
        <>
          <Tabs value={tab} onChange={switchTab} tabs={[{ id: "overview", label: "Overview" }, { id: "keywords", label: "Organic keywords" }, { id: "pages", label: "Top pages" }, { id: "subdomains", label: "Subdomains" }, { id: "competitors", label: "Competitors" }]} />
          {tab === "overview" && (!ov ? <Spinner /> : <>
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
              <Stat label="Organic traffic (est./mo)" value={fmt(o.etv)} sub={`cost ${money(ov.cost, 3)}`} /><Stat label="Organic keywords" value={fmt(o.count)} /><Stat label="Traffic value" value={money(o.estimated_paid_traffic_cost, 0)} /><Stat label="Top 3" value={fmt((o.pos_1 ?? 0) + (o.pos_2_3 ?? 0))} /><Stat label="New / lost" value={`${fmt(o.is_new)} / ${fmt(o.is_lost)}`} /><Stat label="Up / down" value={`${fmt(o.is_up)} / ${fmt(o.is_down)}`} />
            </div>
            <div className="grid lg:grid-cols-3 gap-4">
              <Card title="Organic traffic & keywords (12 months)" className="lg:col-span-2"><div className="h-56"><ResponsiveContainer><LineChart data={hist}><XAxis dataKey="m" tick={{ fontSize: 10 }} /><YAxis yAxisId="l" tick={{ fontSize: 10 }} width={50} /><YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} width={50} /><Tooltip /><Line yAxisId="l" dataKey="traffic" stroke="#0f766e" dot={false} strokeWidth={2} /><Line yAxisId="r" dataKey="keywords" stroke="#f59e0b" dot={false} /><Line yAxisId="l" dataKey="paid" stroke="#6366f1" dot={false} /></LineChart></ResponsiveContainer></div></Card>
              <Card title="Position distribution"><div className="h-56"><ResponsiveContainer><BarChart data={dist}><XAxis dataKey="bucket" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} width={40} /><Tooltip /><Bar dataKey="count" fill="#0f766e" radius={3} /></BarChart></ResponsiveContainer></div></Card>
            </div>
          </>)}
          {tab === "keywords" && <Card>
            <div className="flex flex-wrap items-end gap-2 mb-3 text-xs"><Field label="Max position"><input className="input !w-24" value={kwFilter.posMax} onChange={(e) => setKwFilter({ ...kwFilter, posMax: e.target.value })} /></Field><Field label="Keyword contains"><input className="input !w-40" value={kwFilter.word} onChange={(e) => setKwFilter({ ...kwFilter, word: e.target.value })} /></Field><Field label="SERP element"><select className="input !w-auto" value={kwFilter.type} onChange={(e) => setKwFilter({ ...kwFilter, type: e.target.value })}><option value="">Any</option><option value="organic">Organic</option><option value="featured_snippet">Featured snippet</option><option value="local_pack">Local pack</option><option value="paid">Paid</option></select></Field><Button loading={busy} onClick={() => load("keywords")}>Apply (new request)</Button>{kws && <span className="text-muted">{fmt(kws.total)} total, showing {kws.rows.length}</span>}</div>
            {!kws ? <Spinner /> : <KeywordTable rows={kws.rows} csvName={`${q.target}-keywords.csv`} extraColumns={[{ key: "position", label: "Pos", numeric: true, render: (r) => <span>{r.position ?? "–"}{r.prev_position != null && r.position != null && r.prev_position !== r.position && <span className={`ml-1 text-[10px] ${r.position < r.prev_position ? "text-ok" : "text-bad"}`}>{r.position < r.prev_position ? "▲" : "▼"}{Math.abs(r.prev_position - r.position)}</span>}</span> }, { key: "etv", label: "Traffic", numeric: true, render: (r) => fmt(r.etv) }, { key: "url", label: "URL", render: (r) => r.url ? <a className="text-brand text-xs truncate block max-w-[280px]" href={r.url} target="_blank" rel="noreferrer">{r.url}</a> : "–" }, { key: "serp_features", label: "SF", render: (r) => <span className="text-xs text-muted">{(r.serp_features ?? []).filter((f) => f !== "organic").slice(0, 4).join(", ")}</span>, csv: (r) => (r.serp_features ?? []).join("|") }]} />}
          </Card>}
          {tab === "pages" && <Card>{!pages ? <Spinner /> : <DataTable rows={pages} rowKey={(r) => String(r.page)} csvName={`${q.target}-pages.csv`} columns={[{ key: "page", label: "Page", render: (r) => <a className="text-brand text-xs" href={String(r.page)} target="_blank" rel="noreferrer">{String(r.page)}</a> }, { key: "etv", label: "Traffic", numeric: true, render: (r) => fmt(r.etv) }, { key: "keywords", label: "Keywords", numeric: true }, { key: "pos_1", label: "#1", numeric: true }, { key: "pos_2_3", label: "2–3", numeric: true }, { key: "pos_4_10", label: "4–10", numeric: true }, { key: "pos_11_20", label: "11–20", numeric: true }, { key: "is_new", label: "New", numeric: true }, { key: "is_lost", label: "Lost", numeric: true }]} />}</Card>}
          {tab === "subdomains" && <Card>{!subs ? <Spinner /> : <DataTable rows={subs} rowKey={(r) => String(r.subdomain)} columns={[{ key: "subdomain", label: "Subdomain" }, { key: "etv", label: "Traffic", numeric: true, render: (r) => fmt(r.etv) }, { key: "keywords", label: "Keywords", numeric: true }, { key: "pos_1", label: "#1", numeric: true }, { key: "pos_2_3", label: "2–3", numeric: true }, { key: "pos_4_10", label: "4–10", numeric: true }]} />}</Card>}
          {tab === "competitors" && <Card>{!comps ? <Spinner /> : <DataTable rows={comps} rowKey={(r) => String(r.domain)} csvName={`${q.target}-competitors.csv`} columns={[{ key: "domain", label: "Competitor", render: (r) => <button className="font-medium hover:underline" onClick={() => submit({ target: String(r.domain), loc: q.loc, lang: q.lang })}>{String(r.domain)}</button> }, { key: "intersections", label: "Common keywords", numeric: true, render: (r) => fmt(r.intersections) }, { key: "avg_position", label: "Avg pos", numeric: true, render: (r) => Number(r.avg_position).toFixed(1) }, { key: "common_etv", label: "Common traffic", numeric: true, render: (r) => fmt(r.common_etv) }, { key: "total_etv", label: "Total traffic", numeric: true, render: (r) => fmt(r.total_etv) }, { key: "total_keywords", label: "Total keywords", numeric: true, render: (r) => fmt(r.total_keywords) }]} />}</Card>}
        </>
      )}
    </Page>
  );
}
