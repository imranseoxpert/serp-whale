"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ENGINES, type Engine } from "@/lib/shared/engines";

export default function NewLlm() {
  const router = useRouter();
  const [name, setName] = useState(""); const [brand, setBrand] = useState(""); const [variants, setVariants] = useState(""); const [website, setWebsite] = useState(""); const [comps, setComps] = useState(""); const [terms, setTerms] = useState("");
  const [engines, setEngines] = useState<Engine[]>(["google_ai_overview", "chatgpt"]); const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en"); const [model, setModel] = useState("gpt-4.1-mini"); const [sched, setSched] = useState(0);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const termList = terms.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ id: number }>("/api/llm-tracker", { body: { name: name || brand, brands: [{ name: brand, variants: variants.split(",").map((s) => s.trim()).filter(Boolean), website: website || undefined, main: true }], competitors: comps.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), engines, location_code: loc?.location_code, language_code: lang, terms: termList.map((t) => { const [term, tags] = t.split("#"); return { term: term.trim(), tags: tags ? tags.split(",").map((s) => s.trim()) : [] }; }), model_name: model, schedule_days: sched } }); if (confirm("Tracker created. Run it now?")) await api(`/api/llm-tracker/${r.id}`, { body: {} }); router.push(`/llm-rank-tracker/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const perRun = termList.length * engines.length;
  return (
    <Page title="New LLM rank tracker">
      <Card>
        <div className="grid md:grid-cols-3 gap-3">
          <Field label="Tracker name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={brand || "My brand"} /></Field>
          <Field label="Main brand name" hint="Matched as whole words, case-insensitive"><input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} /></Field>
          <Field label="Other spellings (comma separated)"><input className="input" value={variants} onChange={(e) => setVariants(e.target.value)} placeholder="Acme Corp, acme.io" /></Field>
          <Field label="Website (for citation matching)"><input className="input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="acme.com" /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} />
          <Field label="Search terms / prompts (one per line; add #tag1,tag2 for tags)" className="md:col-span-2"><textarea className="input h-40 font-mono text-xs" value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={"best project management software #commercial\nhow to track backlinks #informational"} /></Field>
          <Field label="Known competitors (one per line; more are discovered automatically with AI)"><textarea className="input h-40 text-xs" value={comps} onChange={(e) => setComps(e.target.value)} /></Field>
          <div className="md:col-span-2"><span className="label">AI engines</span><div className="grid sm:grid-cols-2 gap-2">{ENGINES.map((e) => <label key={e.id} className="flex items-start gap-2 text-sm border border-line rounded p-2"><input type="checkbox" checked={engines.includes(e.id)} onChange={(ev) => setEngines(ev.target.checked ? [...engines, e.id] : engines.filter((x) => x !== e.id))} /><span><span className="font-medium">{e.name}</span><div className="text-xs text-muted">{e.note}</div></span></label>)}</div></div>
          <div><Field label="ChatGPT model"><input className="input" value={model} onChange={(e) => setModel(e.target.value)} /></Field><Field label="Schedule"><select className="input" value={sched} onChange={(e) => setSched(Number(e.target.value))}><option value={0}>On demand</option><option value={1}>Daily</option><option value={7}>Weekly</option><option value={30}>Monthly</option></select></Field></div>
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!brand || !termList.length || !engines.length} onClick={submit}>Create tracker</Button><span className="text-xs text-muted">{perRun} AI requests per run · roughly ${(perRun * 0.003).toFixed(2)}–${(perRun * 0.01).toFixed(2)} depending on engines. Sentiment needs a Google NLP key; competitor discovery needs an AI provider key (Settings).</span></div>
      </Card>
    </Page>
  );
}
