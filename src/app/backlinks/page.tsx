"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, fmt, money, Button, Field } from "@/components/ui";
import { DomainForm } from "@/components/DomainForm";
import { DataTable } from "@/components/DataTable";
import { BACKLINK_FILTER_FIELDS, type Filter } from "@/lib/shared/backlink-filters";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line } from "recharts";
import { X } from "lucide-react";

type Sum = { target: string; summary: Record<string, unknown>; new_lost: Record<string, unknown>[]; history: Record<string, unknown>[]; cost: number };

function FilterBuilder({ filters, setFilters }: { filters: Filter[]; setFilters: (f: Filter[]) => void }) {
  const add = () => setFilters([...filters, { field: "dofollow", op: "=", value: true }]);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {filters.map((f, i) => {
        const def = BACKLINK_FILTER_FIELDS.find((d) => d.id === f.field);
        const set = (p: Partial<Filter>) => setFilters(filters.map((x, k) => (k === i ? { ...x, ...p } : x)));
        return (
          <span key={i} className="inline-flex items-center gap-1 border border-line rounded px-1 py-0.5 bg-gray-50">
            <select className="input !py-0.5 !w-auto !text-xs" value={f.field} onChange={(e) => { const d = BACKLINK_FILTER_FIELDS.find((x) => x.id === e.target.value)!; set({ field: d.id, op: d.type === "str" ? "like" : "=", value: d.type === "bool" ? true : "" }); }}>{BACKLINK_FILTER_FIELDS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select>
            {def?.type !== "bool" && <select className="input !py-0.5 !w-auto !text-xs" value={f.op} onChange={(e) => set({ op: e.target.value })}>{(def?.type === "str" ? ["like", "not_like", "=", "<>", "regex"] : ["=", "<>", ">", "<", ">=", "<="]).map((o) => <option key={o}>{o}</option>)}</select>}
            {def?.type === "bool" ? <select className="input !py-0.5 !w-auto !text-xs" value={String(f.value)} onChange={(e) => set({ value: e.target.value === "true" })}><option value="true">yes</option><option value="false">no</option></select> : <input className="input !py-0.5 !w-28 !text-xs" placeholder={def?.type === "str" ? "%text%" : def?.type === "date" ? "2026-01-01 00:00:00 +00:00" : "value"} value={String(f.value)} onChange={(e) => set({ value: def?.type === "num" ? Number(e.target.value) : e.target.value })} />}
            <button onClick={() => setFilters(filters.filter((_, k) => k !== i))}><X size={12} /></button>
          </span>
        );
      })}
      <Button size="sm" onClick={add}>+ filter</Button>
    </div>
  );
}

export default function Backlinks() {
  const [target, setTarget] = useState<string | null>(null);
  const [tab, setTab] = useState("summary");
  const [sum, setSum] = useState<Sum | null>(null);
  const [rows, setRows] = useState<Record<string, Record<string, unknown>[]>>({});
  const [totals, setTotals] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [mode, setMode] = useState("one_per_domain");
  const [status, setStatus] = useState("live");
  const [offset, setOffset] = useState(0);
  const load = async (section: string, t = target, off = 0) => {
    if (!t) return; setBusy(true); setErr(null);
    try {
      if (section === "summary") setSum(await api<Sum>("/api/backlinks", { body: { target: t, section } }));
      else { const r = await api<{ rows: Record<string, unknown>[]; total: number }>("/api/backlinks", { body: { target: t, section, filters, mode, status, limit: 200, offset: off } }); setRows((x) => ({ ...x, [section]: off ? [...(x[section] ?? []), ...r.rows] : r.rows })); setTotals((x) => ({ ...x, [section]: r.total })); }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const submit = (v: { target: string }) => { setTarget(v.target); setSum(null); setRows({}); setTab("summary"); load("summary", v.target); };
  const switchTab = (t: string) => { setTab(t); setOffset(0); if (t !== "summary" && !rows[t]) load(t, target, 0); };
  const s = (sum?.summary ?? {}) as Record<string, number & Record<string, number>>;
  const nl = (sum?.new_lost ?? []).map((x) => ({ m: String(x.date).slice(0, 7), new: x.new_backlinks, lost: -Number(x.lost_backlinks ?? 0), new_rd: x.new_referring_domains, lost_rd: -Number(x.lost_referring_domains ?? 0) }));
  const hist = (sum?.history ?? []).map((x) => ({ m: String(x.date).slice(0, 7), backlinks: x.backlinks, rd: x.referring_domains, rank: x.rank }));
  const tldRows = Object.entries((s.referring_links_tld as unknown as Record<string, number>) ?? {}).map(([tld, n]) => ({ tld, n }));
  const typeRows = Object.entries((s.referring_links_types as unknown as Record<string, number>) ?? {}).map(([t, n]) => ({ t, n }));
  const countryRows = Object.entries((s.referring_links_countries as unknown as Record<string, number>) ?? {}).map(([c, n]) => ({ c, n }));
  const link = (u: unknown) => u ? <a className="text-brand text-xs break-all" href={String(u)} target="_blank" rel="noreferrer">{String(u)}</a> : "–";
  return (
    <Page title="Backlinks Analytics" desc="Backlink profile from DataForSEO: totals, rank, new & lost over time, all backlinks with 24 filters, referring domains, anchors, top pages and link competitors.">
      <DomainForm onSubmit={submit} busy={busy && !sum} error={err} withLocation={false} />
      {target && (
        <>
          <Tabs value={tab} onChange={switchTab} tabs={[{ id: "summary", label: "Summary" }, { id: "backlinks", label: "Backlinks" }, { id: "referring_domains", label: "Referring domains" }, { id: "anchors", label: "Anchors" }, { id: "pages", label: "Top pages" }, { id: "competitors", label: "Competitors" }]} />
          {tab === "summary" && (!sum ? <Spinner /> : <>
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
              <Stat label="Backlinks" value={fmt(s.backlinks)} sub={`cost ${money(sum.cost, 3)}`} /><Stat label="Referring domains" value={fmt(s.referring_domains)} sub={`${fmt(s.referring_main_domains)} main domains`} /><Stat label="Domain rank" value={fmt(s.rank)} sub={`spam ${fmt(s.backlinks_spam_score)}`} /><Stat label="Dofollow / nofollow" value={`${fmt(s.referring_links_attributes?.nofollow != null ? (s.backlinks ?? 0) - (s.referring_links_attributes?.nofollow ?? 0) : null)} / ${fmt(s.referring_links_attributes?.nofollow)}`} /><Stat label="Referring IPs" value={fmt(s.referring_ips)} sub={`${fmt(s.referring_subnets)} subnets`} /><Stat label="Broken" value={fmt(s.broken_backlinks)} sub={`${fmt(s.broken_pages)} broken pages`} />
            </div>
            <div className="grid lg:grid-cols-2 gap-4 mb-4">
              <Card title="New vs lost backlinks (monthly)"><div className="h-52"><ResponsiveContainer><BarChart data={nl}><XAxis dataKey="m" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} width={50} /><Tooltip /><Bar dataKey="new" fill="#16a34a" stackId="a" /><Bar dataKey="lost" fill="#dc2626" stackId="a" /></BarChart></ResponsiveContainer></div></Card>
              <Card title="Backlinks & referring domains history"><div className="h-52"><ResponsiveContainer><LineChart data={hist}><XAxis dataKey="m" tick={{ fontSize: 10 }} /><YAxis yAxisId="l" tick={{ fontSize: 10 }} width={60} /><YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} width={50} /><Tooltip /><Line yAxisId="l" dataKey="backlinks" stroke="#0f766e" dot={false} /><Line yAxisId="r" dataKey="rd" stroke="#f59e0b" dot={false} /></LineChart></ResponsiveContainer></div></Card>
            </div>
            <div className="grid md:grid-cols-3 gap-4">
              <Card title="Link types"><table className="table text-xs"><tbody>{typeRows.map((r) => <tr key={r.t}><td>{r.t}</td><td className="num">{fmt(r.n)}</td></tr>)}</tbody></table></Card>
              <Card title="Top TLDs"><table className="table text-xs"><tbody>{tldRows.slice(0, 10).map((r) => <tr key={r.tld}><td>.{r.tld}</td><td className="num">{fmt(r.n)}</td></tr>)}</tbody></table></Card>
              <Card title="Countries"><table className="table text-xs"><tbody>{countryRows.slice(0, 10).map((r) => <tr key={r.c}><td>{r.c || "unknown"}</td><td className="num">{fmt(r.n)}</td></tr>)}</tbody></table></Card>
            </div>
          </>)}
          {(tab === "backlinks" || tab === "referring_domains") && <Card>
            <div className="flex flex-wrap items-end gap-3 mb-3">
              {tab === "backlinks" && <><Field label="Mode"><select className="input !w-auto" value={mode} onChange={(e) => setMode(e.target.value)}><option value="one_per_domain">One per domain</option><option value="one_per_anchor">One per anchor</option><option value="as_is">All links</option></select></Field><Field label="Status"><select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="live">Live</option><option value="lost">Lost</option><option value="all">All</option></select></Field></>}
              <div className="flex-1"><span className="label">Filters</span><FilterBuilder filters={filters} setFilters={setFilters} /></div>
              <Button variant="primary" loading={busy} onClick={() => { setOffset(0); load(tab, target, 0); }}>Apply</Button>
              <span className="text-xs text-muted">{fmt(totals[tab])} total · showing {rows[tab]?.length ?? 0}</span>
            </div>
            {!rows[tab] ? <Spinner /> : tab === "backlinks" ? <DataTable rows={rows[tab]} rowKey={(r, i) => `${r.url_from}-${i}`} csvName={`${target}-backlinks.csv`} columns={[{ key: "url_from", label: "Source page", render: (r) => <div>{link(r.url_from)}<div className="text-[11px] text-muted truncate max-w-[300px]">{String(r.page_from_title ?? "")}</div></div> }, { key: "anchor", label: "Anchor", render: (r) => <span className="text-xs">{String(r.anchor ?? "")}{r.dofollow ? "" : <span className="badge ml-1">nofollow</span>}{r.is_new ? <span className="badge badge-ok ml-1">new</span> : null}{r.is_lost ? <span className="badge badge-bad ml-1">lost</span> : null}</span> }, { key: "url_to", label: "Target", render: (r) => link(r.url_to) }, { key: "domain_from_rank", label: "DR", numeric: true }, { key: "page_from_rank", label: "PR", numeric: true }, { key: "backlink_spam_score", label: "Spam", numeric: true }, { key: "item_type", label: "Type" }, { key: "first_seen", label: "First seen", render: (r) => String(r.first_seen ?? "").slice(0, 10) }, { key: "last_seen", label: "Last seen", render: (r) => String(r.last_seen ?? "").slice(0, 10) }]} />
              : <DataTable rows={rows[tab]} rowKey={(r) => String(r.domain)} csvName={`${target}-referring-domains.csv`} columns={[{ key: "domain", label: "Domain", render: (r) => <span className="font-medium">{String(r.domain)}</span> }, { key: "rank", label: "Rank", numeric: true }, { key: "backlinks", label: "Backlinks", numeric: true, render: (r) => fmt(r.backlinks) }, { key: "referring_pages", label: "Pages", numeric: true, render: (r) => fmt(r.referring_pages) }, { key: "backlinks_spam_score", label: "Spam", numeric: true }, { key: "broken_backlinks", label: "Broken", numeric: true }, { key: "first_seen", label: "First seen", render: (r) => String(r.first_seen ?? "").slice(0, 10) }]} />}
            {rows[tab] && rows[tab].length < (totals[tab] ?? 0) && <div className="mt-2"><Button loading={busy} onClick={() => { const o = offset + 200; setOffset(o); load(tab, target, o); }}>Load 200 more</Button></div>}
          </Card>}
          {tab === "anchors" && <Card>{!rows.anchors ? <Spinner /> : <DataTable rows={rows.anchors} rowKey={(r) => String(r.anchor)} csvName={`${target}-anchors.csv`} columns={[{ key: "anchor", label: "Anchor" }, { key: "backlinks", label: "Backlinks", numeric: true, render: (r) => fmt(r.backlinks) }, { key: "referring_domains", label: "Ref. domains", numeric: true, render: (r) => fmt(r.referring_domains) }, { key: "rank", label: "Rank", numeric: true }, { key: "first_seen", label: "First seen", render: (r) => String(r.first_seen ?? "").slice(0, 10) }]} />}</Card>}
          {tab === "pages" && <Card>{!rows.pages ? <Spinner /> : <DataTable rows={rows.pages} rowKey={(r) => String(r.url)} csvName={`${target}-pages.csv`} columns={[{ key: "url", label: "Page", render: (r) => link(r.url) }, { key: "backlinks", label: "Backlinks", numeric: true, render: (r) => fmt(r.backlinks) }, { key: "referring_domains", label: "Ref. domains", numeric: true, render: (r) => fmt(r.referring_domains) }, { key: "page_rank", label: "PR", numeric: true }, { key: "page_summary", label: "Title", render: (r) => <span className="text-xs text-muted">{String((r.page_summary as Record<string, unknown>)?.title ?? "")}</span> }]} />}</Card>}
          {tab === "competitors" && <Card>{!rows.competitors ? <Spinner /> : <DataTable rows={rows.competitors} rowKey={(r) => String(r.target)} csvName={`${target}-link-competitors.csv`} columns={[{ key: "target", label: "Domain", render: (r) => <button className="font-medium hover:underline" onClick={() => submit({ target: String(r.target) })}>{String(r.target)}</button> }, { key: "rank", label: "Rank", numeric: true }, { key: "intersections", label: "Common ref. domains", numeric: true, render: (r) => fmt(r.intersections) }]} />}</Card>}
        </>
      )}
    </Page>
  );
}
