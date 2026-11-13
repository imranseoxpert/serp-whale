"use client";
import { use, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { api, usePoll, useApi, downloadCsv } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, Button, Field, Badge, fmt, money, Pre, Collapsible, Toggle } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import type { Pt } from "@/lib/gmb-grid";

const GmbMap = dynamic(() => import("@/components/GmbMap"), { ssr: false });
type Snap = { id: number; created_at: string; status: string; cost: number; done: number; total: number; type: string; arp: number | null; atrp: number | null; solv: number | null; top3: number; top10: number; points: number; ranked: number };
type Ov = { tracker: { id: number; name: string; business_name: string; lat: number; lng: number; grid: Pt[]; keywords: { keyword: string; enabled: boolean }[]; priority: number; schedule_days: number; schedule_hour: number; tags: string[]; cid: string | null; place_id: string | null; group_id: number | null }; snapshots: Snap[]; last: Snap | null; perKeyword: { keyword: string; enabled: boolean; arp: number | null; solv: number | null; top3: number; points: number; prev_arp: number | null }[]; annotations: { id: number; date: string; text: string }[]; running: { done: number; total: number } | null; logs: { id: number; created_at: string; level: string; message: string }[] };
type GridRow = { point_index: number; lat: number; lng: number; rank: number | null; listings: { rank: number; title: string; cid: string | null; place_id: string | null; rating: number | null; reviews: number | null; lat: number | null; lng: number | null; category: string | null; address: string | null; hours?: unknown }[] };
type Comp = { key: string; title: string; cid: string | null; place_id: string | null; rating: number | null; reviews: number | null; category: string | null; address: string | null; lat: number | null; lng: number | null; appearances: number; avg_rank: number; coverage: number; solv: number; top3: number; hours?: Record<string, { open: { hour: number; minute: number }; close: { hour: number; minute: number } }[]>; claimed?: boolean };

export default function GmbDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, reload } = usePoll<Ov>(`/api/gmb-tracker/${id}`, (d) => !!d?.running, 5000);
  const [tab, setTab] = useState("map");
  const [snapId, setSnapId] = useState<number | null>(null);
  const [kw, setKw] = useState<string | null>(null);
  const [focus, setFocus] = useState<Comp | null>(null);
  const [point, setPoint] = useState<GridRow | null>(null);
  const [compareA, setCompareA] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [small, setSmall] = useState(false);
  const doneSnaps = data?.snapshots.filter((s) => s.status === "done") ?? [];
  const curSnap = snapId ?? doneSnaps[doneSnaps.length - 1]?.id ?? null;
  const curKw = kw ?? data?.tracker.keywords[0]?.keyword ?? "";
  const grid = useApi<GridRow[]>(curSnap ? `/api/gmb-tracker/${id}?view=grid&snapshot=${curSnap}&keyword=${encodeURIComponent(curKw)}` : null, [curSnap, curKw]);
  const prevSnapId = doneSnaps[doneSnaps.findIndex((s) => s.id === curSnap) - 1]?.id ?? null;
  const prevGrid = useApi<GridRow[]>(prevSnapId ? `/api/gmb-tracker/${id}?view=grid&snapshot=${prevSnapId}&keyword=${encodeURIComponent(curKw)}` : null, [prevSnapId, curKw]);
  const comps = useApi<Comp[]>(curSnap ? `/api/gmb-tracker/${id}?view=competitors&snapshot=${curSnap}&keyword=${encodeURIComponent(curKw)}` : null, [curSnap, curKw]);
  const points = useMemo(() => {
    if (!data) return [];
    const g = new Map((grid.data ?? []).map((r) => [r.point_index, r]));
    return data.tracker.grid.map((p, i) => { const r = g.get(i); let rank = r?.rank ?? null; if (focus && r) { const l = r.listings.find((x) => (x.cid ?? x.place_id ?? x.title) === focus.key); rank = l?.rank ?? null; } return { ...p, rank: r ? rank : undefined, label: r ? `#${rank ?? "20+"}` : undefined }; });
  }, [data, grid.data, focus]);
  const changes = useMemo(() => { if (!prevGrid.data || !grid.data || focus) return undefined; const pm = new Map(prevGrid.data.map((r) => [r.point_index, r.rank ?? 21])); return data?.tracker.grid.map((_, i) => { const c = grid.data!.find((r) => r.point_index === i); if (!c || !pm.has(i)) return null; return pm.get(i)! - (c.rank ?? 21); }); }, [prevGrid.data, grid.data, focus, data]);
  if (!data) return <Spinner />;
  const t = data.tracker; const s = doneSnaps.find((x) => x.id === curSnap);
  const run = async (mode?: "live" | "queue") => { setBusy(true); try { await api(`/api/gmb-tracker/${id}`, { body: { mode } }); reload(); } catch (e) { alert((e as Error).message); } finally { setBusy(false); } };
  const exportGrid = () => downloadCsv(`${t.name}-${curKw}-grid.csv`, (grid.data ?? []).map((r) => ({ keyword: curKw, lat: r.lat, lng: r.lng, rank: r.rank ?? "20+", top3: r.listings.slice(0, 3).map((l) => l.title).join(" | ") })));
  const now = new Date(); const dayKey = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][now.getUTCDay()];
  const openNow = (h?: Comp["hours"]) => { const d = h?.[dayKey]; if (!d?.length) return null; const m = now.getUTCHours() * 60 + now.getUTCMinutes(); return d.some((x) => x.open.hour * 60 + x.open.minute <= m && m <= x.close.hour * 60 + x.close.minute); };
  return (
    <Page title={t.name} desc={`${t.business_name} · ${t.grid.filter((p) => p.enabled).length} grid points · ${t.keywords.length} keywords${t.cid ? ` · cid ${t.cid}` : ""}`} actions={<>
      <Button loading={busy || !!data.running} onClick={() => run()}>{data.running ? `Running ${data.running.done}/${data.running.total}` : t.priority === 0 ? "Run now (live)" : "Run now (queue)"}</Button>
      {t.priority !== 0 && <Button loading={busy || !!data.running} onClick={() => confirm("Live mode costs $0.002 per request. Continue?") && run("live")}>Run live</Button>}
      <Button onClick={exportGrid}>Export grid CSV</Button><Button onClick={() => window.print()}>Print / PDF</Button>
    </>}>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
        <Stat label="Average rank (ARP)" value={s?.arp ?? "–"} sub="unranked counts as 21" /><Stat label="Avg top rank (ATRP)" value={s?.atrp ?? "–"} sub="ranked points only" /><Stat label="Share of Local Voice" value={s?.solv != null ? `${s.solv}%` : "–"} sub="points in top 3" /><Stat label="Top 3 / top 10" value={`${fmt(s?.top3)} / ${fmt(s?.top10)}`} /><Stat label="Ranked points" value={`${fmt(s?.ranked)} / ${fmt(s?.points)}`} /><Stat label="Snapshots" value={doneSnaps.length} sub={`total ${money(data.snapshots.reduce((a, x) => a + x.cost, 0), 3)}`} />
      </div>
      <div className="card mb-4 flex flex-wrap items-end gap-3">
        <Field label="Snapshot"><select className="input !w-auto" value={curSnap ?? ""} onChange={(e) => setSnapId(Number(e.target.value))}>{doneSnaps.map((x) => <option key={x.id} value={x.id}>{x.created_at} · ARP {x.arp}</option>)}</select></Field>
        <Field label="Keyword"><select className="input !w-auto" value={curKw} onChange={(e) => { setKw(e.target.value); setFocus(null); }}>{t.keywords.map((k) => <option key={k.keyword} value={k.keyword}>{k.keyword}{k.enabled ? "" : " (disabled)"}</option>)}</select></Field>
        {focus && <Badge tone="brand">Showing {focus.title} <button className="ml-1" onClick={() => setFocus(null)}>×</button></Badge>}
        <Toggle checked={small} onChange={setSmall} label="Small markers" />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "map", label: "Map" }, { id: "keywords", label: "Keywords" }, { id: "competitors", label: "Competitors" }, { id: "birdseye", label: "Bird's eye view" }, { id: "progress", label: "Progress" }, { id: "compare", label: "Compare" }, { id: "history", label: "Trend & annotations" }, { id: "settings", label: "Settings" }]} />
      {tab === "map" && <div className="grid lg:grid-cols-3 gap-4"><div className="lg:col-span-2">{grid.loading && !grid.data ? <Spinner /> : <GmbMap center={[t.lat, t.lng]} points={points} small={small} height={600} changes={changes} businesses={[{ lat: t.lat, lng: t.lng, title: t.business_name, me: true }, ...(focus && focus.lat && focus.lng ? [{ lat: focus.lat, lng: focus.lng, title: focus.title }] : [])]} onPointClick={(i) => setPoint((grid.data ?? []).find((r) => r.point_index === i) ?? null)} />}</div>
        <Card title={point ? `Grid point · ${point.lat}, ${point.lng}` : "Click a grid point"}>{point ? <ol className="text-xs divide-y divide-line max-h-[540px] overflow-auto">{point.listings.map((l) => <li key={l.rank} className={`py-1 flex gap-2 ${(t.cid && l.cid === t.cid) || l.title.toLowerCase() === t.business_name.toLowerCase() ? "bg-green-50" : ""}`}><span className="w-5 text-muted">{l.rank}</span><div><div className="font-medium">{l.title}</div><div className="text-muted">{l.category}{l.rating ? ` · ★${l.rating} (${l.reviews})` : ""}</div></div></li>)}</ol> : <div className="text-muted text-sm">Green 1–3 · amber 4–10 · orange 11–20 · red not in top 20. Arrows show change vs the previous snapshot.</div>}</Card></div>}
      {tab === "keywords" && <Card><DataTable rows={data.perKeyword} rowKey={(r) => r.keyword} csvName={`${t.name}-keywords.csv`} columns={[{ key: "keyword", label: "Keyword", render: (r) => <button className="font-medium hover:underline" onClick={() => { setKw(r.keyword); setTab("map"); }}>{r.keyword}{!r.enabled && <span className="badge ml-1">disabled</span>}</button> }, { key: "arp", label: "Avg rank", numeric: true, render: (r) => <span>{r.arp ?? "–"}{r.prev_arp != null && r.arp != null && r.prev_arp !== r.arp && <span className={`ml-1 text-[10px] ${r.arp < r.prev_arp ? "text-ok" : "text-bad"}`}>{r.arp < r.prev_arp ? "▲" : "▼"}{Math.abs(r.prev_arp - r.arp).toFixed(1)}</span>}</span> }, { key: "solv", label: "SoLV", numeric: true, render: (r) => r.solv != null ? `${r.solv}%` : "–" }, { key: "top3", label: "Top 3 points", numeric: true }, { key: "points", label: "Points", numeric: true }, { key: "enabled", label: "", render: (r) => <Button size="sm" onClick={async () => { await api(`/api/gmb-tracker/${id}`, { method: "PATCH", body: { keywords: t.keywords.map((k) => (k.keyword === r.keyword ? { ...k, enabled: !k.enabled } : k)) } }); reload(); }}>{r.enabled ? "Disable" : "Enable"}</Button> }]} /></Card>}
      {tab === "competitors" && <Card title={`Competitors across the grid · ${curKw}`}>{!comps.data ? <Spinner /> : <DataTable rows={comps.data} rowKey={(r) => r.key} csvName={`${t.name}-competitors.csv`} defaultSort={{ key: "solv", dir: "desc" }} columns={[{ key: "title", label: "Business", render: (r) => <button className={`text-left hover:underline ${(t.cid && r.cid === t.cid) || r.title.toLowerCase() === t.business_name.toLowerCase() ? "font-bold text-bad" : "font-medium"}`} onClick={() => { setFocus(r); setTab("map"); }}>{r.title}<div className="text-xs text-muted font-normal">{r.category} · {r.address}</div></button> }, { key: "solv", label: "SoLV", numeric: true, render: (r) => `${r.solv}%` }, { key: "avg_rank", label: "Avg rank", numeric: true }, { key: "coverage", label: "Coverage", numeric: true, render: (r) => `${r.coverage}%` }, { key: "rating", label: "Rating", numeric: true, render: (r) => r.rating ? `★${r.rating}` : "–" }, { key: "reviews", label: "Reviews", numeric: true, render: (r) => fmt(r.reviews) }, { key: "hours", label: "Open now", render: (r) => { const o = openNow(r.hours); return o == null ? "–" : <Badge tone={o ? "ok" : "bad"}>{o ? "open" : "closed"}</Badge>; }, csv: (r) => String(openNow(r.hours) ?? "") }, { key: "claimed", label: "Claimed", render: (r) => r.claimed == null ? "–" : r.claimed ? "yes" : "no" }]} />}</Card>}
      {tab === "birdseye" && <Card title="Bird's eye view — average rank per keyword across snapshots"><div className="overflow-auto"><table className="table text-xs"><thead><tr><th>Keyword</th>{doneSnaps.map((x) => <th key={x.id}>{x.created_at.slice(0, 10)}</th>)}</tr></thead><tbody>{t.keywords.map((k) => <tr key={k.keyword}><td className="font-medium">{k.keyword}</td>{doneSnaps.map((x) => <BirdCell key={x.id} id={id} sid={x.id} kw={k.keyword} />)}</tr>)}</tbody></table></div></Card>}
      {tab === "progress" && <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-3">{doneSnaps.slice(-4).map((x) => <ProgressMap key={x.id} id={id} snap={x} kw={curKw} t={t} />)}</div>}
      {tab === "compare" && <div><div className="card mb-3 flex gap-3 items-end"><Field label="Compare with snapshot"><select className="input !w-auto" value={compareA ?? ""} onChange={(e) => setCompareA(Number(e.target.value))}><option value="">—</option>{doneSnaps.map((x) => <option key={x.id} value={x.id}>{x.created_at}</option>)}</select></Field></div><div className="grid md:grid-cols-2 gap-3">{[curSnap, compareA].filter(Boolean).map((sid) => <ProgressMap key={sid} id={id} snap={doneSnaps.find((x) => x.id === sid)!} kw={curKw} t={t} big />)}</div></div>}
      {tab === "history" && <div className="grid md:grid-cols-2 gap-4"><Card title="ARP & SoLV trend"><div className="h-56"><ResponsiveContainer><LineChart data={doneSnaps.map((x) => ({ d: x.created_at.slice(0, 10), arp: x.arp, solv: x.solv }))}><XAxis dataKey="d" tick={{ fontSize: 10 }} /><YAxis yAxisId="l" reversed domain={[1, 21]} tick={{ fontSize: 10 }} width={30} /><YAxis yAxisId="r" orientation="right" domain={[0, 100]} tick={{ fontSize: 10 }} width={35} /><Tooltip /><Line yAxisId="l" dataKey="arp" stroke="#0f766e" strokeWidth={2} /><Line yAxisId="r" dataKey="solv" stroke="#f59e0b" /></LineChart></ResponsiveContainer></div></Card>
        <Card title="Snapshots & annotations"><table className="table text-xs mb-3"><tbody>{[...data.snapshots].reverse().map((x) => <tr key={x.id}><td>{x.created_at}</td><td>{x.type}</td><td><Badge tone={x.status === "done" ? "ok" : "warn"}>{x.status} {x.done}/{x.total}</Badge></td><td className="num">{money(x.cost, 4)}</td><td><button className="text-bad" onClick={async () => { if (confirm("Delete snapshot?")) { await api(`/api/gmb-tracker/${id}?snapshot=${x.id}`, { method: "DELETE" }); reload(); } }}>delete</button></td></tr>)}</tbody></table>
          <div className="flex gap-2"><input type="date" className="input !w-auto" id="gann-date" defaultValue={new Date().toISOString().slice(0, 10)} /><input className="input" id="gann-text" placeholder="Annotation" /><Button onClick={async () => { await api("/api/annotations", { body: { owner_type: "gmb_tracker", owner_id: Number(id), date: (document.getElementById("gann-date") as HTMLInputElement).value, text: (document.getElementById("gann-text") as HTMLInputElement).value } }); reload(); }}>Add</Button></div>
          <ul className="text-sm mt-2">{data.annotations.map((a) => <li key={a.id}><span className="text-muted">{a.date}</span> {a.text}</li>)}</ul>
          <Collapsible title="Run log"><Pre>{data.logs.map((l) => `[${l.created_at}] ${l.level} ${l.message}`).join("\n")}</Pre></Collapsible></Card></div>}
      {tab === "settings" && <Card title="Settings"><div className="grid md:grid-cols-4 gap-3"><Field label="Name"><input className="input" defaultValue={t.name} id="g-name" /></Field><Field label="Rerun every N days"><input className="input" type="number" defaultValue={t.schedule_days} id="g-sched" /></Field><Field label="Hour (UTC)"><input className="input" type="number" defaultValue={t.schedule_hour} id="g-hour" /></Field><Field label="Queue"><select className="input" defaultValue={t.priority} id="g-prio"><option value={0}>Live</option><option value={1}>Standard</option><option value={2}>High</option></select></Field><Field label="Add keywords (one per line)" className="md:col-span-2"><textarea className="input h-24" id="g-kw" /></Field><Field label="Tags"><input className="input" defaultValue={t.tags.join(", ")} id="g-tags" /></Field></div>
        <div className="mt-3 flex gap-2"><Button variant="primary" onClick={async () => { const v = (i: string) => (document.getElementById(i) as HTMLInputElement).value; const add = v("g-kw").split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean); await api(`/api/gmb-tracker/${id}`, { method: "PATCH", body: { name: v("g-name"), schedule_days: Number(v("g-sched")), schedule_hour: Number(v("g-hour")), priority: Number(v("g-prio")), tags: v("g-tags").split(",").map((s) => s.trim()).filter(Boolean), keywords: [...t.keywords, ...add.filter((k) => !t.keywords.some((x) => x.keyword === k)).map((k) => ({ keyword: k, enabled: true }))] } }); reload(); }}>Save</Button><Button variant="danger" onClick={async () => { if (confirm("Delete this report and all snapshots?")) { await api(`/api/gmb-tracker/${id}`, { method: "DELETE" }); router.push("/gmb-tracker"); } }}>Delete report</Button></div></Card>}
    </Page>
  );
}

function BirdCell({ id, sid, kw }: { id: string; sid: number; kw: string }) {
  const { data } = useApi<GridRow[]>(`/api/gmb-tracker/${id}?view=grid&snapshot=${sid}&keyword=${encodeURIComponent(kw)}`);
  if (!data) return <td>…</td>;
  const ranks = data.map((r) => r.rank ?? 21); const arp = ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : null;
  const c = arp == null ? "" : arp <= 3 ? "bg-green-100" : arp <= 10 ? "bg-amber-100" : arp <= 20 ? "bg-orange-100" : "bg-red-100";
  return <td className={`num ${c}`}>{arp?.toFixed(1) ?? "–"}</td>;
}

function ProgressMap({ id, snap, kw, t, big }: { id: string; snap: Snap; kw: string; t: Ov["tracker"]; big?: boolean }) {
  const { data } = useApi<GridRow[]>(`/api/gmb-tracker/${id}?view=grid&snapshot=${snap.id}&keyword=${encodeURIComponent(kw)}`);
  const g = new Map((data ?? []).map((r) => [r.point_index, r]));
  const ranks = (data ?? []).map((r) => r.rank ?? 21); const arp = ranks.length ? (ranks.reduce((a, b) => a + b, 0) / ranks.length).toFixed(1) : "–";
  return <Card title={<span className="text-sm">{snap.created_at.slice(0, 10)} · ARP {arp}</span>}>{!data ? <Spinner /> : <GmbMap center={[t.lat, t.lng]} points={t.grid.map((p, i) => ({ ...p, rank: g.get(i)?.rank ?? null }))} small height={big ? 460 : 260} />}</Card>;
}
