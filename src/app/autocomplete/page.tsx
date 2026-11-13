"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ReportsIndex } from "@/components/Reports";
import { expandSeed, AMAZON_STORES } from "@/lib/shared/autocomplete";

export default function Autocomplete() {
  const router = useRouter();
  const [seeds, setSeeds] = useState("");
  const [engine, setEngine] = useState("google");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [amazon, setAmazon] = useState("US");
  const [letters, setLetters] = useState(true);
  const [questions, setQuestions] = useState(false);
  const [exclude, setExclude] = useState("");
  const [workers, setWorkers] = useState(5);
  const [metrics, setMetrics] = useState(false);
  const [aiSeed, setAiSeed] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seedList = seeds.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const lookups = seedList.reduce((n, s) => n + expandSeed(s, { letters, questions }).length, 0);
  const run = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ id: number }>("/api/autocomplete", { body: { seeds, engine, location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang, amazon_store: amazon, letters, questions, exclude, workers, metrics } }); router.push(`/autocomplete/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const genSeeds = async () => {
    if (!aiSeed) return;
    setBusy(true);
    try { const r = await api<{ seeds: string[] }>("/api/ai/seeds", { body: { keyword: aiSeed, count: 20 } }); setSeeds((s) => (s ? s + "\n" : "") + r.seeds.join("\n")); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Page title="Bulk Autocomplete" desc="Google, Bing, YouTube and Amazon suggestions. Letters a–z, question/comparison modifiers and * wildcard templates. Free — metrics are optional via DataForSEO.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-3 gap-3">
          <Field label="Seed keywords (one per line; use * as a wildcard slot)" className="md:row-span-3"><textarea className="input h-40 font-mono text-xs" value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder="standing desk&#10;how to clean * machine" />
            <div className="flex gap-1 mt-1"><input className="input !text-xs" placeholder="Generate related seeds with AI from…" value={aiSeed} onChange={(e) => setAiSeed(e.target.value)} /><Button size="sm" onClick={genSeeds} loading={busy}>AI seeds</Button></div></Field>
          <Field label="Engine"><select className="input" value={engine} onChange={(e) => setEngine(e.target.value)}><option value="google">Google</option><option value="bing">Bing</option><option value="youtube">YouTube</option><option value="amazon">Amazon</option></select></Field>
          {engine === "amazon" ? <Field label="Amazon store"><select className="input" value={amazon} onChange={(e) => setAmazon(e.target.value)}>{Object.entries(AMAZON_STORES).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></Field> : <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly />}
          <div className="flex flex-col gap-2 pt-1"><Toggle checked={letters} onChange={setLetters} label="Letters a–z before and after (~52 lookups/seed)" /><Toggle checked={questions} onChange={setQuestions} label="Questions & comparisons (~180 lookups/seed, English)" /><Toggle checked={metrics} onChange={setMetrics} label="Check metrics after (DataForSEO)" /></div>
          <Field label="Exclude words (one per line, whole-word)"><textarea className="input h-16 text-xs" value={exclude} onChange={(e) => setExclude(e.target.value)} /></Field>
          <Field label="Workers (1–50)"><input className="input" type="number" min={1} max={50} value={workers} onChange={(e) => setWorkers(Number(e.target.value))} /></Field>
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!seedList.length} onClick={run}>Extract suggestions</Button><span className="text-xs text-muted">{seedList.length} seeds → {lookups.toLocaleString()} lookups</span></div>
      </Card>
      <ReportsIndex tool="autocomplete" basePath="/autocomplete" summaryCols={[{ label: "Suggestions", value: (r) => String(r.summary.suggestions ?? "") }, { label: "Engine", value: (r) => String(r.config.engine ?? "") }]} />
    </Page>
  );
}
