"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Stat, fmt, money } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { KeywordTable, IntentBadge, KdBadge, Sparkline } from "@/components/KeywordTable";
import type { KwRow } from "@/lib/tools/keyword-explorer";

const MODES = [["suggestions", "Suggestions (phrase match)"], ["related", "Related keywords"], ["ideas", "Keyword ideas (broad)"], ["questions", "Questions"], ["longtail", "Long-tail (4+ words)"]] as const;

export default function KeywordExplorer() {
  const [seed, setSeed] = useState("");
  const [mode, setMode] = useState<string>("suggestions");
  const [engine, setEngine] = useState<"google" | "bing">("google");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [limit, setLimit] = useState(300);
  const [rows, setRows] = useState<KwRow[]>([]);
  const [seedRow, setSeedRow] = useState<KwRow | null>(null);
  const [cost, setCost] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ rows: KwRow[]; cost: number; seedRow: KwRow | null }>("/api/keyword-explorer", { body: { seed, mode, engine, location_code: loc?.location_code, language_code: lang, limit } });
      setRows(r.rows); setSeedRow(r.seedRow); setCost(r.cost);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Page title="Keyword Explorer" desc="Keyword ideas with volume, difficulty, CPC, intent and 12-month trend from DataForSEO Labs (Google or Bing). Save results to lists or send them to a tracker.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-6 gap-3 items-end">
          <Field label="Seed keyword" className="md:col-span-2"><input className="input" value={seed} onChange={(e) => setSeed(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} placeholder="e.g. standing desk" /></Field>
          <Field label="Mode"><select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map(([v, l]) => <option key={v} value={v} disabled={v === "related" && engine === "bing"}>{l}</option>)}</select></Field>
          <Field label="Engine"><select className="input" value={engine} onChange={(e) => setEngine(e.target.value as "google" | "bing")}><option value="google">Google</option><option value="bing">Bing</option></select></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} />
          <Field label="Max results"><input className="input" type="number" value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></Field>
          <Button variant="primary" loading={busy} onClick={run}>Explore</Button>
        </div>
        <ErrorBox error={err} />
      </Card>
      {seedRow && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
          <Stat label="Seed volume" value={fmt(seedRow.volume)} sub={<Sparkline trend={seedRow.trend} />} />
          <Stat label="Difficulty" value={<KdBadge kd={seedRow.kd} />} />
          <Stat label="CPC" value={money(seedRow.cpc, 2)} />
          <Stat label="Intent" value={<IntentBadge intent={seedRow.intent} />} />
          <Stat label="Results found" value={fmt(rows.length)} />
          <Stat label="Request cost" value={money(cost, 3)} />
        </div>
      )}
      {rows.length > 0 && <Card><KeywordTable rows={rows} csvName={`keyword-explorer-${seed}.csv`} /></Card>}
    </Page>
  );
}
