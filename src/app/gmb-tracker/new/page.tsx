"use client";
import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { generateGrid, type GridConfig, type Pt } from "@/lib/gmb-grid";

const GmbMap = dynamic(() => import("@/components/GmbMap"), { ssr: false });
type Biz = { title: string; address: string; place_id: string | null; cid: string | null; lat: number | null; lng: number | null; rating?: number | null; reviews?: number | null; source: string };

export default function NewGmb() {
  const router = useRouter();
  const [q, setQ] = useState(""); const [results, setResults] = useState<Biz[]>([]); const [biz, setBiz] = useState<Biz | null>(null);
  const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en");
  const [name, setName] = useState(""); const [kw, setKw] = useState(""); const [priority, setPriority] = useState(1); const [schedule, setSchedule] = useState(0); const [hour, setHour] = useState(6);
  const [cfg, setCfg] = useState<GridConfig>({ shape: "square", size: 7, spacing: 0.5, unit: "mi", radiusMode: false, radius: 2, polygon: [], polygonMode: "grid", randomCount: 25 });
  const [custom, setCustom] = useState<Pt[]>([]); const [disabled, setDisabled] = useState<Set<string>>(new Set()); const [drawing, setDrawing] = useState(false); const [addMode, setAddMode] = useState(false);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const base = useMemo(() => (biz?.lat && biz.lng ? generateGrid(biz.lat, biz.lng, cfg) : []), [biz, cfg]);
  const points: Pt[] = useMemo(() => [...base, ...custom].map((p) => ({ ...p, enabled: !disabled.has(`${p.lat},${p.lng}`) })), [base, custom, disabled]);
  const search = async () => { setBusy(true); setErr(null); try { setResults(await api<Biz[]>("/api/gmb-tracker/search", { body: { q, location_code: loc?.location_code, language_code: lang } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const create = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ id: number }>("/api/gmb-tracker", { body: { name: name || biz?.title, business_name: biz?.title, place_id: biz?.place_id, cid: biz?.cid, lat: biz?.lat, lng: biz?.lng, location_code: loc?.location_code, language_code: lang, grid: points, grid_config: cfg, keywords: kw.split(/\r?\n/).filter((s) => s.trim()), priority, schedule_days: schedule, schedule_hour: hour } }); if (confirm("Report created. Run the first scan now?")) await api(`/api/gmb-tracker/${r.id}`, { body: {} }); router.push(`/gmb-tracker/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const enabledCount = points.filter((p) => p.enabled).length; const kwCount = kw.split(/\r?\n/).filter((s) => s.trim()).length;
  const unit = cfg.unit === "mi" ? 1609.344 : cfg.unit === "km" ? 1000 : 1;
  return (
    <Page title="New GMB rank tracker report">
      <div className="grid lg:grid-cols-3 gap-4">
        <div className="space-y-4">
          <Card title="1. Business">
            <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly />
            <div className="flex gap-2 mt-2"><input className="input" placeholder="Business name, or paste a Google Maps URL" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} /><Button loading={busy} onClick={search}>Search</Button></div>
            <ul className="mt-2 text-sm max-h-48 overflow-auto divide-y divide-line">{results.map((r, i) => <li key={i}><button className={`w-full text-left py-1 px-1 rounded hover:bg-gray-50 ${biz === r ? "bg-teal-50" : ""}`} onClick={() => { setBiz(r); setName(r.title); }}><div className="font-medium">{r.title}</div><div className="text-xs text-muted">{r.address}{r.rating ? ` · ★${r.rating} (${r.reviews})` : ""}{r.cid ? ` · cid ${r.cid}` : ""}</div></button></li>)}</ul>
            {biz && !biz.lat && <div className="grid grid-cols-2 gap-2 mt-2"><Field label="Latitude"><input className="input" onChange={(e) => setBiz({ ...biz, lat: Number(e.target.value) })} /></Field><Field label="Longitude"><input className="input" onChange={(e) => setBiz({ ...biz, lng: Number(e.target.value) })} /></Field></div>}
          </Card>
          <Card title="2. Grid">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Shape"><select className="input" value={cfg.shape} onChange={(e) => setCfg({ ...cfg, shape: e.target.value as GridConfig["shape"] })}><option value="square">Square</option><option value="circle">Circle</option><option value="polygon">Custom polygon</option></select></Field>
              <Field label="Units"><select className="input" value={cfg.unit} onChange={(e) => setCfg({ ...cfg, unit: e.target.value as GridConfig["unit"] })}><option value="mi">Miles</option><option value="km">Kilometres</option><option value="m">Meters</option></select></Field>
              {cfg.shape !== "polygon" && <><Field label="Grid size (n × n)"><select className="input" value={cfg.size} onChange={(e) => setCfg({ ...cfg, size: Number(e.target.value) })}>{[3, 5, 7, 9, 11, 13, 15].map((n) => <option key={n} value={n}>{n}×{n}</option>)}</select></Field>
                <div className="pt-5"><Toggle checked={cfg.radiusMode} onChange={(v) => setCfg({ ...cfg, radiusMode: v })} label="Use radius" /></div>
                {cfg.radiusMode ? <Field label={`Radius (${cfg.unit})`}><input className="input" type="number" step={0.1} value={cfg.radius} onChange={(e) => setCfg({ ...cfg, radius: Number(e.target.value) })} /></Field> : <Field label={`Spacing between points (${cfg.unit})`}><input className="input" type="number" step={0.1} value={cfg.spacing} onChange={(e) => setCfg({ ...cfg, spacing: Number(e.target.value) })} /></Field>}</>}
              {cfg.shape === "polygon" && <><Field label="Fill"><select className="input" value={cfg.polygonMode} onChange={(e) => setCfg({ ...cfg, polygonMode: e.target.value as "grid" | "random" })}><option value="grid">Uniform grid</option><option value="random">Random pins</option></select></Field>{cfg.polygonMode === "grid" ? <Field label={`Spacing (${cfg.unit})`}><input className="input" type="number" step={0.1} value={cfg.spacing} onChange={(e) => setCfg({ ...cfg, spacing: Number(e.target.value) })} /></Field> : <Field label="Number of pins"><input className="input" type="number" value={cfg.randomCount} onChange={(e) => setCfg({ ...cfg, randomCount: Number(e.target.value) })} /></Field>}<div className="col-span-2 flex gap-2"><Button size="sm" variant={drawing ? "primary" : "default"} onClick={() => { setDrawing(!drawing); setAddMode(false); }}>{drawing ? "Finish polygon" : "Draw polygon (click map)"}</Button><Button size="sm" onClick={() => setCfg({ ...cfg, polygon: [] })}>Clear</Button><span className="text-xs text-muted self-center">{cfg.polygon?.length ?? 0} vertices</span></div></>}
            </div>
            <div className="flex gap-2 mt-2 text-xs"><Button size="sm" variant={addMode ? "primary" : "default"} onClick={() => { setAddMode(!addMode); setDrawing(false); }}>{addMode ? "Done adding" : "Add custom markers"}</Button><Button size="sm" onClick={() => { setDisabled(new Set()); setCustom([]); }}>Reset markers</Button><span className="self-center text-muted">Click a marker to disable/enable it. {enabledCount} active points.</span></div>
          </Card>
          <Card title="3. Keywords & schedule">
            <Field label="Report name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label={`Keywords (one per line) · ${kwCount}`}><textarea className="input h-28 font-mono text-xs" value={kw} onChange={(e) => setKw(e.target.value)} /></Field>
            <div className="grid grid-cols-3 gap-2"><Field label="DataForSEO queue"><select className="input" value={priority} onChange={(e) => setPriority(Number(e.target.value))}><option value={0}>Live (instant, $0.002)</option><option value={1}>Standard ($0.0006)</option><option value={2}>High ($0.0012)</option></select></Field><Field label="Rerun every N days"><input className="input" type="number" min={0} value={schedule} onChange={(e) => setSchedule(Number(e.target.value))} /></Field><Field label="Hour (UTC)"><input className="input" type="number" min={0} max={23} value={hour} onChange={(e) => setHour(Number(e.target.value))} /></Field></div>
            <ErrorBox error={err} />
            <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!biz?.lat || !enabledCount || !kwCount} onClick={create}>Create report</Button><span className="text-xs text-muted">{enabledCount} points × {kwCount} keywords = {enabledCount * kwCount} requests ≈ ${(enabledCount * kwCount * (priority === 0 ? 0.002 : priority === 2 ? 0.0012 : 0.0006)).toFixed(2)} per run</span></div>
          </Card>
        </div>
        <div className="lg:col-span-2">
          {biz?.lat && biz.lng ? <GmbMap center={[biz.lat, biz.lng]} points={points} radiusM={cfg.shape !== "polygon" && cfg.radiusMode ? cfg.radius * unit : undefined} polygon={cfg.polygon} businesses={[{ lat: biz.lat, lng: biz.lng, title: biz.title, me: true }]} height={640} onPointClick={(i) => { const p = points[i]; const k = `${p.lat},${p.lng}`; const s = new Set(disabled); if (s.has(k)) s.delete(k); else s.add(k); setDisabled(s); }} onMapClick={(lat, lng) => { if (drawing) setCfg({ ...cfg, polygon: [...(cfg.polygon ?? []), [lat, lng]] }); else if (addMode) setCustom([...custom, { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), enabled: true }]); }} /> : <div className="card h-[640px] flex items-center justify-center text-muted">Search and select a business to place the grid</div>}
        </div>
      </div>
    </Page>
  );
}
