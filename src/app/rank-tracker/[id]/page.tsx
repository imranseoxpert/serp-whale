"use client";
import { use, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, usePoll, useApi } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, Button, Field, Modal, Badge, fmt, money, Pre, Collapsible } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { TrackerForm, type TrackerDraft } from "@/components/TrackerForm";
import { KeywordActions } from "@/components/KeywordActions";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, ScatterChart, Scatter, ZAxis, BarChart, Bar, Legend } from "recharts";
import Papa from "papaparse";

type Row = { id: number; keyword: string; tags: string[]; weight: number; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; enabled: boolean; position: number | null; prev_position: number | null; diff: number | null; start_position: number | null; url: string | null; title: string | null; status: string | null; local_pack: number | null; pixels: number | null; pixels_diff: number | null; paa: boolean; sf: string[]; competitors: Record<string, { position: number; url: string } | null>; history: (number | null)[]; stale: boolean };
type Ov = { tracker: TrackerDraft & { id: number; last_run_at: string | null; mode: string; depth: number; track_pixels: number; business_name: string | null }; snapshots: { id: number; created_at: string; status: string; cost: number; done: number; total: number; type: string }[]; series: { snapshot_id: number; date: string; avg_position: number | null; visibility: number; top3: number; top10: number; top20: number; top100: number; tracked: number }[]; rows: Row[]; distribution: Record<string, number>; annotations: { id: number; date: string; text: string; type: string }[]; running: { done: number; total: number } | null; logs: { id: number; level: string; message: string; created_at: string }[] };

function Hist({ h }: { h: (number | null)[] }) {
  if (h.length < 2) return null;
  const pts = h.map((p) => (p ?? 101));
  const w = 70, hh = 18;
  const d = pts.map((p, i) => `${(i / (pts.length - 1)) * w},${(Math.min(p, 101) / 101) * hh}`).join(" ");
  return <svg width={w} height={hh}><polyline points={d} fill="none" stroke="#0f766e" strokeWidth="1.5" /></svg>;
}

export default function TrackerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [range, setRange] = useState({ from: "", to: "" });
  const { data, reload } = usePoll<Ov>(`/api/rank-tracker/${id}?from=${range.from}&to=${range.to}`, (d) => !!d?.running, 4000);
  const [tab, setTab] = useState("overview");
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false); const [addText, setAddText] = useState("");
  const [mapOpen, setMapOpen] = useState(false); const [csvRows, setCsvRows] = useState<Record<string, string>[]>([]); const [mapping, setMapping] = useState<Record<string, string>>({});
  const [serpKw, setSerpKw] = useState<Row | null>(null);
  const [sfOnly, setSfOnly] = useState(false);
  const [annText, setAnnText] = useState("");
  if (!data) return <Spinner />;
  const t = data.tracker;
  const act = async (body: Record<string, unknown>) => { setBusy(true); try { await api(`/api/rank-tracker/${id}/keywords`, { body }); reload(); } catch (e) { alert((e as Error).message); } finally { setBusy(false); } };
  const run = async (ids?: number[]) => { setBusy(true); try { await api(`/api/rank-tracker/${id}/run`, { body: { keywordIds: ids } }); reload(); } catch (e) { alert((e as Error).message); } finally { setBusy(false); } };
  const selRows = data.rows.filter((r) => sel.has(r.id));
  const rows = sfOnly ? data.rows.filter((r) => r.sf.length) : data.rows;
  const last = data.series[data.series.length - 1];
  const comps = (t.competitors as string[]).map((c) => c.split("|")[0].trim());
  const onFile = (f: File) => Papa.parse<Record<string, string>>(f, { header: true, skipEmptyLines: true, complete: (res) => { setCsvRows(res.data); const cols = res.meta.fields ?? []; const g = (n: string[]) => cols.find((c) => n.includes(c.toLowerCase())) ?? ""; setMapping({ keyword: g(["keyword", "keywords", "query"]), volume: g(["volume", "search volume", "sv"]), cpc: g(["cpc"]), kd: g(["kd", "difficulty"]), intent: g(["intent"]), tags: g(["tags", "tag"]), weight: g(["weight"]) }); } });
  const doMap = () => act({ action: "map", rows: csvRows.map((r) => ({ keyword: r[mapping.keyword] ?? "", volume: mapping.volume && r[mapping.volume] ? Number(r[mapping.volume]) : null, cpc: mapping.cpc && r[mapping.cpc] ? Number(r[mapping.cpc]) : null, kd: mapping.kd && r[mapping.kd] ? Number(r[mapping.kd]) : null, intent: mapping.intent ? r[mapping.intent] || null : null, weight: mapping.weight && r[mapping.weight] ? Number(r[mapping.weight]) : null, tags: mapping.tags && r[mapping.tags] ? r[mapping.tags].split(",").map((s) => s.trim()) : [] })).filter((r) => r.keyword) }).then(() => setMapOpen(false));
  const posCell = (p: number | null, diff: number | null) => <span>{p ?? <span className="text-muted">100+</span>}{diff != null && diff !== 0 && <span className={`ml-1 text-[10px] ${diff > 0 ? "text-ok" : "text-bad"}`}>{diff > 0 ? "▲" : "▼"}{Math.abs(diff)}</span>}</span>;
  return (
    <Page title={t.name} desc={`${t.domain} · ${t.location_name} · ${t.language_code} · ${t.device} · depth ${t.depth} · ${t.mode}${t.last_run_at ? ` · last run ${t.last_run_at}` : ""}`} actions={<>
      <Button loading={busy || !!data.running} onClick={() => run()}>{data.running ? `Running ${data.running.done}/${data.running.total}` : "Run now"}</Button>
      <a className="btn" href={`/api/rank-tracker/${id}/export`}>CSV</a>
      <Link className="btn" href={`/rank-tracker/${id}/report`} target="_blank">PDF / HTML report</Link>
      <Button onClick={() => setAddOpen(true)} variant="primary">Add keywords</Button>
    </>}>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
        <Stat label="Average position" value={last?.avg_position ?? "–"} sub={data.series.length > 1 ? `was ${data.series[data.series.length - 2].avg_position}` : undefined} />
        <Stat label="Visibility" value={last ? `${last.visibility}%` : "–"} />
        <Stat label="Top 3 / 10" value={`${fmt(last?.top3)} / ${fmt(last?.top10)}`} />
        <Stat label="Improved / declined" value={`${fmt(data.distribution.improved)} / ${fmt(data.distribution.declined)}`} tone={data.distribution.improved >= data.distribution.declined ? "ok" : "bad"} />
        <Stat label="New / lost" value={`${fmt(data.distribution.new)} / ${fmt(data.distribution.lost)}`} />
        <Stat label="Snapshots" value={fmt(data.snapshots.length)} sub={`total cost ${money(data.snapshots.reduce((s, x) => s + x.cost, 0), 3)}`} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "overview", label: "Overview" }, { id: "pages", label: "Pages" }, { id: "distribution", label: "Rankings distribution" }, { id: "competitors", label: "Competitors discovery" }, { id: "fluctuation", label: "Keyword fluctuation" }, { id: "insights", label: "Insights" }, { id: "snapshots", label: "Snapshots & annotations" }, { id: "settings", label: "Settings" }]} />
      {tab === "overview" && <>
        <Card className="mb-4" title="Average position & visibility" actions={<div className="flex gap-2 items-center text-xs"><input type="date" className="input !py-1" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /><input type="date" className="input !py-1" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>}>
          <div className="h-56"><ResponsiveContainer><LineChart data={data.series.map((s) => ({ ...s, d: s.date.slice(0, 10) }))}><XAxis dataKey="d" tick={{ fontSize: 10 }} /><YAxis yAxisId="l" reversed domain={[1, "auto"]} tick={{ fontSize: 10 }} width={35} /><YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} width={40} unit="%" /><Tooltip /><Legend /><Line yAxisId="l" type="monotone" dataKey="avg_position" name="Avg position" stroke="#0f766e" strokeWidth={2} dot={data.series.length < 40} connectNulls={false} /><Line yAxisId="r" type="monotone" dataKey="visibility" name="Visibility %" stroke="#f59e0b" dot={false} />{data.annotations.map((a) => <ReferenceLine key={a.id} yAxisId="l" x={a.date.slice(0, 10)} stroke={a.type === "google_update" ? "#dc2626" : "#6366f1"} strokeDasharray="3 3" label={{ value: a.text.slice(0, 18), fontSize: 9, position: "top" }} />)}</LineChart></ResponsiveContainer></div>
        </Card>
        {selRows.length > 0 && <div className="card py-2 mb-2 flex flex-wrap items-center gap-2 text-sm">
          <KeywordActions keywords={selRows.map((r) => ({ keyword: r.keyword, volume: r.volume, cpc: r.cpc, kd: r.kd, intent: r.intent, tags: r.tags }))} />
          <Button size="sm" loading={busy} onClick={() => run(selRows.map((r) => r.id))}>Run partial scan</Button>
          <Button size="sm" loading={busy} onClick={() => confirm(`Check metrics for ${selRows.length} keywords?`) && act({ action: "metrics", ids: selRows.map((r) => r.id) })}>Check metrics</Button>
          <Button size="sm" onClick={() => { const add = prompt("Tags to add") ?? ""; const remove = prompt("Tags to remove") ?? ""; act({ action: "tags", ids: selRows.map((r) => r.id), add: add.split(",").map((s) => s.trim()).filter(Boolean), remove: remove.split(",").map((s) => s.trim()).filter(Boolean) }); }}>Tags</Button>
          <Button size="sm" onClick={() => { const w = prompt("Weight 0–1000 (0 = track only, excluded from averages)", "100"); if (w != null) act({ action: "weight", ids: selRows.map((r) => r.id), weight: Number(w) }); }}>Weight</Button>
          <Button size="sm" onClick={() => act({ action: "enable", ids: selRows.map((r) => r.id), enabled: !selRows[0].enabled })}>{selRows[0].enabled ? "Disable" : "Enable"}</Button>
          <Button size="sm" variant="danger" onClick={() => confirm(`Remove ${selRows.length} keywords and their history?`) && act({ action: "remove", ids: selRows.map((r) => r.id) })}>Remove</Button>
        </div>}
        <Card>
          <DataTable rows={rows} rowKey={(r) => r.id} selectable selected={sel} onSelect={setSel} csvName={`${t.name}.csv`} defaultSort={{ key: "position", dir: "asc" }} toolbar={<><label className="text-xs inline-flex items-center gap-1"><input type="checkbox" checked={sfOnly} onChange={(e) => setSfOnly(e.target.checked)} /> only with SERP features</label><Button size="sm" onClick={() => setMapOpen(true)}>Map keyword data</Button><Button size="sm" onClick={() => { const txt = prompt("Paste keywords to remove (one per line)"); if (txt) act({ action: "remove_by_text", keywords: txt.split(/\r?\n/) }); }}>Remove by text</Button></>} columns={[
            { key: "keyword", label: "Keyword", render: (r) => <div><button className="font-medium text-left hover:underline" onClick={() => setSerpKw(r)}>{r.keyword}</button>{!r.enabled && <span className="badge ml-1">disabled</span>}{r.stale && <span className="badge badge-warn ml-1" title="Not included in the latest scan">stale</span>}{r.weight !== 100 && <span className="badge ml-1">w{r.weight}</span>}<div className="text-[11px] text-muted">{r.tags.join(", ")}</div></div> },
            { key: "position", label: "Pos", numeric: true, sortValue: (r) => r.position ?? 999, render: (r) => <span>{posCell(r.position, r.diff)}{r.status && r.status !== "–" && <span className={`badge ml-1 ${r.status === "new" ? "badge-ok" : r.status === "lost" ? "badge-bad" : ""}`}>{r.status}</span>}{r.local_pack && <span className="badge badge-brand ml-1" title="Local Pack position">📍{r.local_pack}</span>}{r.paa && <span className="badge ml-1 bg-purple-100 text-purple-800" title="Cited in People Also Ask">PAA</span>}</span> },
            { key: "history", label: "History", render: (r) => <Hist h={r.history} />, csv: (r) => r.history.join("|") },
            { key: "start_position", label: "Start", numeric: true, render: (r) => r.start_position ?? "–" },
            { key: "volume", label: "Volume", numeric: true, render: (r) => fmt(r.volume) },
            { key: "kd", label: "KD", numeric: true, render: (r) => r.kd ?? "–" },
            { key: "cpc", label: "CPC", numeric: true, render: (r) => money(r.cpc, 2) },
            { key: "sf", label: "SF", numeric: true, render: (r) => <span title={r.sf.join(", ")}>{r.sf.length || "–"}</span>, sortValue: (r) => r.sf.length, csv: (r) => r.sf.join("|") },
            ...(t.track_pixels ? [{ key: "pixels", label: "Pixels", numeric: true, render: (r: Row) => <span>{r.pixels ?? "–"}{r.pixels_diff != null && r.pixels_diff !== 0 && <span className={`ml-1 text-[10px] ${r.pixels_diff > 0 ? "text-ok" : "text-bad"}`}>{r.pixels_diff > 0 ? "▲" : "▼"}{Math.abs(r.pixels_diff)}</span>}</span> }] : []),
            ...comps.map((c) => ({ key: `c_${c}`, label: c, numeric: true, render: (r: Row) => r.competitors[c]?.position ?? "–", sortValue: (r: Row) => r.competitors[c]?.position ?? 999, csv: (r: Row) => r.competitors[c]?.position ?? "" })),
            { key: "url", label: "URL", render: (r) => r.url ? <a className="text-brand text-xs truncate block max-w-[260px]" href={r.url} target="_blank" rel="noreferrer" title={r.url}>{r.url.replace(/^https?:\/\/(www\.)?/, "")}</a> : "–" },
          ]} />
        </Card>
      </>}
      {tab === "pages" && <PagesTab id={id} />}
      {tab === "distribution" && <Card title="Rankings distribution over time"><div className="h-64"><ResponsiveContainer><BarChart data={data.series.map((s) => ({ d: s.date.slice(0, 10), "Top 3": s.top3, "4–10": s.top10 - s.top3, "11–20": s.top20 - s.top10, "21–100": s.top100 - s.top20, "Not ranking": s.tracked - s.top100 }))}><XAxis dataKey="d" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} width={40} /><Tooltip /><Legend /><Bar dataKey="Top 3" stackId="a" fill="#0f766e" /><Bar dataKey="4–10" stackId="a" fill="#14b8a6" /><Bar dataKey="11–20" stackId="a" fill="#f59e0b" /><Bar dataKey="21–100" stackId="a" fill="#fbbf24" /><Bar dataKey="Not ranking" stackId="a" fill="#e5e7eb" /></BarChart></ResponsiveContainer></div>
        <div className="grid grid-cols-2 md:grid-cols-8 gap-3 mt-4">{Object.entries(data.distribution).map(([k, v]) => <Stat key={k} label={k.replace(/top(\d+)/, "Top $1")} value={fmt(v)} />)}</div></Card>}
      {tab === "competitors" && <CompetitorsTab id={id} snapshots={data.snapshots} />}
      {tab === "fluctuation" && <FluctuationTab id={id} />}
      {tab === "insights" && <InsightsTab id={id} />}
      {tab === "snapshots" && <div className="grid md:grid-cols-2 gap-4">
        <Card title="Snapshots"><table className="table text-xs"><thead><tr><th>Date</th><th>Type</th><th>Status</th><th className="num">Keywords</th><th className="num">Cost</th><th></th></tr></thead><tbody>{[...data.snapshots].reverse().map((s) => <tr key={s.id}><td>{s.created_at}</td><td>{s.type}</td><td><Badge tone={s.status === "done" ? "ok" : "warn"}>{s.status}</Badge></td><td className="num">{s.done}/{s.total}</td><td className="num">{money(s.cost, 4)}</td><td><button className="text-bad text-xs" onClick={async () => { if (confirm("Delete this snapshot?")) { await api(`/api/rank-tracker/${id}/snapshots?snapshot=${s.id}`, { method: "DELETE" }); reload(); } }}>delete</button></td></tr>)}</tbody></table></Card>
        <Card title="Annotations"><div className="flex gap-2 mb-2"><input type="date" className="input !w-auto" id="ann-date" defaultValue={new Date().toISOString().slice(0, 10)} /><input className="input" placeholder="e.g. Published new guide" value={annText} onChange={(e) => setAnnText(e.target.value)} /><Button onClick={async () => { const date = (document.getElementById("ann-date") as HTMLInputElement).value; await api("/api/annotations", { body: { owner_type: "rank_tracker", owner_id: Number(id), date, text: annText } }); setAnnText(""); reload(); }}>Add</Button></div><ul className="text-sm divide-y divide-line">{data.annotations.map((a) => <li key={a.id} className="py-1 flex gap-2"><span className="text-muted">{a.date}</span><span>{a.text}</span><span className="badge ml-auto">{a.type}</span><button className="text-bad text-xs" onClick={async () => { await api(`/api/annotations?id=${a.id}`, { method: "DELETE" }); reload(); }}>×</button></li>)}</ul>
          <Collapsible title="Run log"><Pre>{data.logs.map((l) => `[${l.created_at}] ${l.level.toUpperCase()} ${l.message}`).join("\n")}</Pre></Collapsible></Card>
      </div>}
      {tab === "settings" && <div className="space-y-4">
        <TrackerForm isEdit initial={{ ...t, location_code: (t as unknown as { location_code: number }).location_code, location_name: t.location_name }} busy={busy} onSubmit={async (d) => { setBusy(true); try { await api(`/api/rank-tracker/${id}`, { method: "PATCH", body: d }); reload(); alert("Saved"); } finally { setBusy(false); } }} />
        <Card title="Danger zone"><div className="flex gap-2"><Button onClick={async () => { const name = prompt("Name for the clone", t.name + " (copy)"); if (!name) return; const r = await api<{ id: number }>(`/api/rank-tracker/${id}`, { method: "PATCH", body: { clone: true, name } }); router.push(`/rank-tracker/${r.id}`); }}>Clone tracker</Button><Button variant="danger" onClick={async () => { if (confirm("Delete tracker and all history?")) { await api(`/api/rank-tracker/${id}`, { method: "DELETE" }); router.push("/rank-tracker"); } }}>Delete tracker</Button></div></Card>
      </div>}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add keywords (one per line)"><textarea className="input h-56 font-mono text-xs" value={addText} onChange={(e) => setAddText(e.target.value)} /><div className="mt-3 flex gap-2 items-center"><Button variant="primary" loading={busy} onClick={async () => { await act({ action: "add", keywords: addText.split(/\r?\n/) }); setAddOpen(false); setAddText(""); }}>Add</Button><span className="text-xs text-muted">New keywords are included in the next run (or run a partial scan).</span></div></Modal>
      <Modal open={mapOpen} onClose={() => setMapOpen(false)} title="Map keyword data from CSV"><input type="file" accept=".csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />{csvRows.length > 0 && <div className="grid grid-cols-2 gap-2 mt-3">{["keyword", "volume", "cpc", "kd", "intent", "tags", "weight"].map((f) => <Field key={f} label={f}><select className="input" value={mapping[f] ?? ""} onChange={(e) => setMapping({ ...mapping, [f]: e.target.value })}><option value="">—</option>{Object.keys(csvRows[0]).map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>)}<div className="col-span-2"><Button variant="primary" loading={busy} disabled={!mapping.keyword} onClick={doMap}>Import</Button></div></div>}</Modal>
      <Modal open={!!serpKw} onClose={() => setSerpKw(null)} title={`SERP history · ${serpKw?.keyword}`} wide>{serpKw && <KeywordSerp id={id} kw={serpKw} domain={t.domain} />}</Modal>
    </Page>
  );
}

function PagesTab({ id }: { id: string }) {
  const { data } = useApi<{ url: string; keywords: number; avg_position: number | null; status: string; list: { keyword: string; position: number; prev: number | null }[] }[]>(`/api/rank-tracker/${id}/analysis?view=pages`);
  if (!data) return <Spinner />;
  return <Card><DataTable rows={data} rowKey={(r) => r.url} csvName="pages.csv" columns={[{ key: "url", label: "Page", render: (r) => <a className="text-brand text-xs break-all" href={r.url} target="_blank" rel="noreferrer">{r.url}</a> }, { key: "status", label: "Status", render: (r) => <Badge tone={r.status === "improved" || r.status === "new" ? "ok" : r.status === "declined" || r.status === "lost" ? "bad" : undefined}>{r.status}</Badge> }, { key: "keywords", label: "Keywords", numeric: true }, { key: "avg_position", label: "Avg pos", numeric: true, render: (r) => r.avg_position?.toFixed(1) ?? "–" }, { key: "list", label: "Ranking keywords", render: (r) => <span className="text-xs">{r.list.map((k) => `${k.keyword} (#${k.position})`).join(", ")}</span>, csv: (r) => r.list.map((k) => `${k.keyword}:${k.position}`).join("|") }]} /></Card>;
}

function CompetitorsTab({ id, snapshots }: { id: string; snapshots: { id: number; created_at: string }[] }) {
  const [snap, setSnap] = useState<number | "">(""); const [depth, setDepth] = useState(20); const [ignore, setIgnore] = useState("");
  const { data } = useApi<{ rows: { domain: string; keywords: number; avg_position: number; std_dev: number; visibility: number; is_me: boolean; is_competitor: boolean }[] }>(`/api/rank-tracker/${id}/analysis?view=competitors&snapshot=${snap}&depth=${depth}&ignore=${encodeURIComponent(ignore)}`, [snap, depth, ignore]);
  return <Card title="Competitors discovery" actions={<div className="flex gap-2 items-center text-xs"><input type="range" min={0} max={Math.max(0, snapshots.length - 1)} value={snap === "" ? snapshots.length - 1 : snapshots.findIndex((s) => s.id === snap)} onChange={(e) => setSnap(snapshots[Number(e.target.value)]?.id ?? "")} /><span>{(snap === "" ? snapshots[snapshots.length - 1] : snapshots.find((s) => s.id === snap))?.created_at.slice(0, 10)}</span><select className="input !w-auto !py-1" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>{[3, 10, 20, 50, 100].map((d) => <option key={d} value={d}>top {d}</option>)}</select><input className="input !w-48 !py-1" placeholder="ignore domains, comma" value={ignore} onChange={(e) => setIgnore(e.target.value)} /></div>}>
    {!data ? <Spinner /> : <>
      <div className="h-72"><ResponsiveContainer><ScatterChart><XAxis dataKey="keywords" name="Keywords" tick={{ fontSize: 10 }} /><YAxis dataKey="avg_position" name="Avg position" reversed tick={{ fontSize: 10 }} /><ZAxis dataKey="visibility" range={[20, 400]} name="Visibility" /><Tooltip cursor={{ strokeDasharray: "3 3" }} content={({ payload }) => payload?.[0] ? <div className="card text-xs">{String((payload[0].payload as { domain: string }).domain)}<br />keywords {String(payload[0].payload.keywords)} · avg {String(payload[0].payload.avg_position)} · vis {String(payload[0].payload.visibility)}%</div> : null} /><Scatter data={data.rows.slice(0, 60)} fill="#0f766e" shape={(p: unknown) => { const q = p as { cx: number; cy: number; payload: { is_me: boolean; is_competitor: boolean; visibility: number } }; return <circle cx={q.cx} cy={q.cy} r={4 + Math.sqrt(q.payload.visibility) * 2} fill={q.payload.is_me ? "#dc2626" : q.payload.is_competitor ? "#f59e0b" : "#0f766e"} fillOpacity={0.6} />; }} /></ScatterChart></ResponsiveContainer></div>
      <DataTable rows={data.rows} rowKey={(r) => r.domain} csvName="competitors.csv" defaultSort={{ key: "visibility", dir: "desc" }} columns={[{ key: "domain", label: "Domain", render: (r) => <span className={r.is_me ? "font-bold text-bad" : r.is_competitor ? "font-medium text-warn" : ""}>{r.domain}</span> }, { key: "visibility", label: "Visibility %", numeric: true }, { key: "keywords", label: "Keywords", numeric: true }, { key: "avg_position", label: "Avg position", numeric: true }, { key: "std_dev", label: "Std. dev", numeric: true }]} />
    </>}
  </Card>;
}

function FluctuationTab({ id }: { id: string }) {
  const { data } = useApi<{ id: number; keyword: string; start: number | null; current: number | null; sf: number; d1: number | null; d7: number | null; d30: number | null; lifetime: number | null; url: string | null }[]>(`/api/rank-tracker/${id}/analysis?view=fluctuation`);
  if (!data) return <Spinner />;
  const d = (v: number | null) => v == null ? "–" : <span className={v > 0 ? "text-ok" : v < 0 ? "text-bad" : ""}>{v > 0 ? "+" : ""}{v}</span>;
  return <Card><DataTable rows={data} rowKey={(r) => r.id} csvName="fluctuation.csv" columns={[{ key: "keyword", label: "Keyword" }, { key: "start", label: "Start", numeric: true, render: (r) => r.start ?? "–" }, { key: "current", label: "Current", numeric: true, render: (r) => r.current ?? "–" }, { key: "sf", label: "SF", numeric: true }, { key: "d1", label: "1 day", numeric: true, render: (r) => d(r.d1) }, { key: "d7", label: "7 days", numeric: true, render: (r) => d(r.d7) }, { key: "d30", label: "30 days", numeric: true, render: (r) => d(r.d30) }, { key: "lifetime", label: "Lifetime", numeric: true, render: (r) => d(r.lifetime) }, { key: "url", label: "URL", render: (r) => <span className="text-xs text-muted break-all">{r.url}</span> }]} /></Card>;
}

function InsightsTab({ id }: { id: string }) {
  const [win, setWin] = useState(14);
  const { data } = useApi<{ keyword: string; id: number; type: string; detail: string }[]>(`/api/rank-tracker/${id}/analysis?view=insights&window=${win}`, [win]);
  const groups: Record<string, string> = { trending_up: "Trending up", trending_down: "Trending down", flickering: "Flickering", pogo_sticking: "Pogo sticking", paa_source: "PAA source" };
  return <Card title="Insights" actions={<label className="text-xs">Trend window <input className="input !w-20 !py-1 inline-block ml-1" type="number" min={7} max={90} value={win} onChange={(e) => setWin(Number(e.target.value))} /> snapshots</label>}>
    {!data ? <Spinner /> : data.length === 0 ? <div className="text-muted text-sm">No insights yet — they appear after at least 3 snapshots. Pogo sticking and flickering need daily tracking.</div> : <div className="grid md:grid-cols-2 gap-4">{Object.entries(groups).map(([k, label]) => { const items = data.filter((d) => d.type === k); if (!items.length) return null; return <div key={k}><h3 className="font-medium mb-1">{label} <span className="badge">{items.length}</span></h3><ul className="text-sm divide-y divide-line">{items.map((i) => <li key={i.id + k} className="py-1"><span className="font-medium">{i.keyword}</span><div className="text-xs text-muted">{i.detail}</div></li>)}</ul></div>; })}</div>}
  </Card>;
}

function KeywordSerp({ id, kw, domain }: { id: string; kw: Row; domain: string }) {
  const { data } = useApi<{ date: string; position: number | null; url: string | null; serp_features: string[]; top_results: { position: number; url: string; domain: string; title: string }[]; competitors: Record<string, { position: number } | null> }[]>(`/api/rank-tracker/${id}/snapshots?keyword=${kw.id}`);
  const [idx, setIdx] = useState<number | null>(null);
  if (!data) return <Spinner />;
  const cur = data[idx ?? data.length - 1];
  return <div className="grid md:grid-cols-3 gap-4">
    <div><div className="h-40"><ResponsiveContainer><LineChart data={data.map((d) => ({ d: d.date.slice(5, 10), p: d.position ?? 101 }))}><XAxis dataKey="d" tick={{ fontSize: 9 }} /><YAxis reversed domain={[1, 101]} tick={{ fontSize: 9 }} width={30} /><Tooltip /><Line dataKey="p" stroke="#0f766e" dot={false} /></LineChart></ResponsiveContainer></div>
      <ul className="text-xs max-h-64 overflow-auto mt-2">{data.map((d, i) => <li key={d.date}><button className={`w-full text-left px-1 py-0.5 rounded ${(idx ?? data.length - 1) === i ? "bg-teal-50" : ""}`} onClick={() => setIdx(i)}>{d.date.slice(0, 16)} · #{d.position ?? "100+"} · SF {d.serp_features.length}</button></li>)}</ul></div>
    <div className="md:col-span-2">{cur && <><div className="text-xs text-muted mb-1">{cur.date} · features: {cur.serp_features.join(", ") || "none"}</div><ol className="text-xs">{cur.top_results.map((r) => <li key={r.position} className={`flex gap-2 py-1 border-b border-line ${r.domain && (r.domain === domain || r.domain.endsWith("." + domain)) ? "bg-green-50" : ""}`}><span className="w-5 text-muted">{r.position}</span><div className="min-w-0"><a className="text-brand" href={r.url} target="_blank" rel="noreferrer">{r.title || r.url}</a><div className="text-muted truncate">{r.url}</div></div></li>)}</ol></>}</div>
  </div>;
}
