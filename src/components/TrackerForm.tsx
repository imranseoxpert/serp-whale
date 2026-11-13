"use client";
import { useEffect, useState } from "react";
import { Card, Field, Button, ErrorBox, Toggle, Tabs } from "./ui";
import { LocLang, type Loc } from "./pickers";
import { takeStashedKeywords } from "./KeywordActions";
import { serpCost } from "@/lib/shared/metrics";

export type TrackerDraft = { name: string; domain: string; include_subdomains: number; engine: string; location_code?: number; location_name?: string; language_code: string; device: string; depth: number; business_name: string; paa_depth: number; track_pixels: number; priority: number; mode: string; competitors: string[]; schedule_days: number; schedule_hour: number; schedule_weekdays: number[]; timezone: string; tags: string[]; keywords?: string[] };

export function TrackerForm({ initial, onSubmit, busy, error, isEdit }: { initial?: Partial<TrackerDraft>; onSubmit: (d: TrackerDraft) => void; busy?: boolean; error?: string | null; isEdit?: boolean }) {
  const [d, setD] = useState<TrackerDraft>({ name: "", domain: "", include_subdomains: 1, engine: "google", language_code: "en", device: "desktop", depth: 30, business_name: "", paa_depth: 0, track_pixels: 0, priority: 1, mode: "live", competitors: [], schedule_days: 0, schedule_hour: 6, schedule_weekdays: [], timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, tags: [], ...initial });
  const [kw, setKw] = useState("");
  const [comp, setComp] = useState((initial?.competitors ?? []).join("\n"));
  const [tab, setTab] = useState("report");
  const [loc, setLoc] = useState<Loc | null>(initial?.location_code ? { location_code: initial.location_code, location_name: initial.location_name ?? "" } : null);
  useEffect(() => { const s = takeStashedKeywords("rank-tracker"); if (s.length) setKw(s.join("\n")); }, []);
  const set = (p: Partial<TrackerDraft>) => setD((x) => ({ ...x, ...p }));
  const submit = () => onSubmit({ ...d, location_code: loc?.location_code, location_name: loc?.location_name, competitors: comp.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), keywords: kw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
  const n = kw.split(/\r?\n/).filter((s) => s.trim()).length;
  const costPerKw = d.mode === "live" ? serpCost(d.depth, "live") : d.mode === "queue" ? serpCost(d.depth, d.priority === 2 ? "high" : "queue") : 0;
  return (
    <Card>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "report", label: "Report" }, { id: "serp", label: "SERP collection" }, { id: "schedule", label: "Schedule" }]} />
      {tab === "report" && <div className="grid md:grid-cols-3 gap-3">
        <Field label="Name (defaults to domain)"><input className="input" value={d.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Domain"><input className="input" value={d.domain} onChange={(e) => set({ domain: e.target.value })} placeholder="example.com" /></Field>
        <div className="pt-5"><Toggle checked={!!d.include_subdomains} onChange={(v) => set({ include_subdomains: v ? 1 : 0 })} label="Include subdomains" /></div>
        <LocLang loc={loc} setLoc={setLoc} lang={d.language_code} setLang={(l) => set({ language_code: l })} device={d.device} setDevice={(v) => set({ device: v })} />
        {!isEdit && <Field label={`Keywords (one per line) · ${n}`} className="md:col-span-2"><textarea className="input h-40 font-mono text-xs" value={kw} onChange={(e) => setKw(e.target.value)} /></Field>}
        <Field label="Competitors (one domain per line; add |Business Name for Local Pack)"><textarea className="input h-40 text-xs" value={comp} onChange={(e) => setComp(e.target.value)} placeholder={"competitor.com\nother.com|Other Co"} /></Field>
        <Field label="Tags (comma separated)"><input className="input" value={d.tags.join(", ")} onChange={(e) => set({ tags: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} /></Field>
        <Field label="Engine"><select className="input" value={d.engine} onChange={(e) => set({ engine: e.target.value })}><option value="google">Google</option><option value="bing">Bing</option></select></Field>
      </div>}
      {tab === "serp" && <div className="grid md:grid-cols-3 gap-3">
        <Field label="Depth (results per keyword)" hint={isEdit ? "Locked after creation" : "Billed per 10 results: depth 30 costs 3× depth 10"}><input className="input" type="number" min={10} max={700} step={10} value={d.depth} disabled={isEdit} onChange={(e) => set({ depth: Number(e.target.value) })} /></Field>
        <Field label="Scrape SERP with"><select className="input" value={d.mode} onChange={(e) => set({ mode: e.target.value })}><option value="live">DataForSEO live (instant, ~$0.002 per 10 results)</option><option value="queue">DataForSEO queue (~$0.0006 standard / $0.0012 high per 10 results)</option><option value="own_ip">My own IP (small sets, best-effort)</option><option value="proxies">Proxies</option></select></Field>
        {d.mode === "queue" && <Field label="Queue priority"><select className="input" value={d.priority} onChange={(e) => set({ priority: Number(e.target.value) })}><option value={1}>Standard</option><option value={2}>High</option></select></Field>}
        <Field label="Business name (Local Pack tracking, DataForSEO only)" hint="Must match the Google listing name (case-insensitive)"><input className="input" value={d.business_name} onChange={(e) => set({ business_name: e.target.value })} /></Field>
        <Field label="PAA click depth (0–4)" hint="Expands People Also Ask to find source URLs; $0.00015 per click"><input className="input" type="number" min={0} max={4} value={d.paa_depth} onChange={(e) => set({ paa_depth: Number(e.target.value) })} /></Field>
        <div className="pt-5"><Toggle checked={!!d.track_pixels} onChange={(v) => set({ track_pixels: v ? 1 : 0 })} label="Track pixels from top (×2 SERP price)" /></div>
      </div>}
      {tab === "schedule" && <div className="grid md:grid-cols-4 gap-3">
        <Field label="Rerun every N days (0 = on demand)"><input className="input" type="number" min={0} max={30} value={d.schedule_days} onChange={(e) => set({ schedule_days: Number(e.target.value) })} /></Field>
        <Field label="Hour of day (UTC)"><input className="input" type="number" min={0} max={23} value={d.schedule_hour} onChange={(e) => set({ schedule_hour: Number(e.target.value) })} /></Field>
        <Field label="Weekdays (blank = any)"><div className="flex gap-1 flex-wrap">{["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((w, i) => <button key={w} type="button" className={`badge cursor-pointer ${d.schedule_weekdays.includes(i) ? "badge-brand" : ""}`} onClick={() => set({ schedule_weekdays: d.schedule_weekdays.includes(i) ? d.schedule_weekdays.filter((x) => x !== i) : [...d.schedule_weekdays, i] })}>{w}</button>)}</div></Field>
        <Field label="Timezone (for reports)"><input className="input" value={d.timezone} onChange={(e) => set({ timezone: e.target.value })} /></Field>
        <div className="md:col-span-4 text-xs text-muted">Scheduled runs happen while the app server is running. Each run creates a snapshot; automations can fire when it finishes.</div>
      </div>}
      <ErrorBox error={error} />
      <div className="mt-4 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!d.domain} onClick={submit}>{isEdit ? "Save changes" : "Create tracker"}</Button>{!isEdit && n > 0 && <span className="text-xs text-muted">Estimated cost per run: ${(n * costPerKw * (d.track_pixels ? 2 : 1)).toFixed(3)}</span>}</div>
    </Card>
  );
}
