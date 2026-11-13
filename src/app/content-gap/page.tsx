"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Spinner, fmt, money } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { KeywordTable, type KwLike } from "@/components/KeywordTable";

type Row = KwLike & { my_position: number | null; my_url: string | null; competitors: Record<string, { position: number; url: string; etv: number }>; competitor_count: number; best_competitor_pos: number | null };

export default function ContentGap() {
  const [mine, setMine] = useState(""); const [comps, setComps] = useState(""); const [mode, setMode] = useState("missing");
  const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en");
  const [res, setRes] = useState<{ rows: Row[]; cost: number } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const compList = comps.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const run = async () => { setBusy(true); setErr(null); try { setRes(await api("/api/content-gap", { body: { mine, competitors: compList, mode, location_code: loc?.location_code, language_code: lang, limit: 1000 } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Page title="Content Gap" desc="Keywords your competitors rank for and you don't (missing), keywords you both rank for (shared), or keywords where you rank below 10 while they rank (weak). Up to 5 competitors; results merged with a per-competitor position.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-5 gap-3">
          <Field label="Your domain"><input className="input" value={mine} onChange={(e) => setMine(e.target.value)} placeholder="example.com" /></Field>
          <Field label="Competitors (one per line, up to 5)" className="md:col-span-2"><textarea className="input h-20" value={comps} onChange={(e) => setComps(e.target.value)} /></Field>
          <Field label="Mode"><select className="input" value={mode} onChange={(e) => setMode(e.target.value)}><option value="missing">Missing (they rank, you don&apos;t)</option><option value="shared">Shared (both rank)</option><option value="weak">Weak (you rank &gt; 10)</option></select></Field>
          <div className="grid gap-2"><LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly /></div>
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} onClick={run} disabled={!mine || !compList.length}>Find gap</Button><span className="text-xs text-muted">~$0.01 + $0.0001/keyword per competitor</span></div>
      </Card>
      {busy && !res && <Spinner />}
      {res && <Card title={<span>{fmt(res.rows.length)} keywords · cost {money(res.cost, 3)}</span>}>
        <KeywordTable rows={res.rows} csvName={`content-gap-${mine}.csv`} extraColumns={[
          { key: "competitor_count", label: "Competitors", numeric: true, render: (r) => `${r.competitor_count}/${compList.length}` },
          { key: "best_competitor_pos", label: "Best comp. pos", numeric: true },
          { key: "my_position", label: "Your pos", numeric: true, render: (r) => r.my_position ?? "–" },
          { key: "competitors", label: "Who ranks", render: (r) => <div className="text-xs">{Object.entries(r.competitors).map(([d, v]) => <div key={d}><span className="text-muted">#{v.position}</span> {d}</div>)}</div>, csv: (r) => Object.entries(r.competitors).map(([d, v]) => `${d}:#${v.position}`).join(" | ") },
        ]} />
      </Card>}
    </Page>
  );
}
