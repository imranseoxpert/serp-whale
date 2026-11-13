"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, money } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { KeywordActions } from "@/components/KeywordActions";

type Out = { source: string; queries: string[]; answer?: string; cost: number; error?: string };

export default function FanOut() {
  const [prompt, setPrompt] = useState(""); const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en"); const [sources, setSources] = useState<string[]>(["chatgpt", "mentions"]);
  const [res, setRes] = useState<Out[] | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setErr(null); try { setRes(await api<Out[]>("/api/fan-out", { body: { prompt, location_code: loc?.location_code, language_code: lang, sources } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const all = Array.from(new Set((res ?? []).flatMap((r) => r.queries)));
  return (
    <Page title="Fan-out Query Extraction" desc="AI engines silently split a prompt into several sub-queries (query fan-out) before answering. See the fan-out queries ChatGPT generates for your prompt, the ones recorded in DataForSEO's LLM Mentions database, and the sources Google AI Mode leans on — then target them with content.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-4 gap-3 items-end">
          <Field label="Prompt / query" className="md:col-span-2"><input className="input" value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} placeholder="best running shoes for flat feet" /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly />
          <div className="md:col-span-3 flex flex-wrap gap-4 text-sm">{[["chatgpt", "ChatGPT web search (~$0.01)"], ["mentions", "LLM Mentions database (~$0.10)"], ["ai_mode", "Google AI Mode sources (~$0.004)"]].map(([k, l]) => <label key={k} className="inline-flex items-center gap-1"><input type="checkbox" checked={sources.includes(k)} onChange={(e) => setSources(e.target.checked ? [...sources, k] : sources.filter((x) => x !== k))} />{l}</label>)}</div>
          <Button variant="primary" loading={busy} disabled={!prompt || !sources.length} onClick={run}>Extract</Button>
        </div>
        <ErrorBox error={err} />
      </Card>
      {res && <>
        {all.length > 0 && <div className="card py-2 mb-3"><KeywordActions keywords={all.map((q) => ({ keyword: q }))} label={`${all.length} unique fan-out queries`} /></div>}
        <div className="grid md:grid-cols-2 gap-4">{res.map((r) => <Card key={r.source} title={<span>{r.source} <span className="text-xs text-muted">· {money(r.cost, 3)}</span></span>}>{r.error ? <div className="text-bad text-sm">{r.error}</div> : <>{r.queries.length === 0 && <div className="text-muted text-sm">No fan-out queries returned.</div>}<ul className="list-disc pl-5 text-sm">{r.queries.map((q) => <li key={q}>{q}</li>)}</ul>{r.answer && <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted">Answer / entities</summary><pre className="whitespace-pre-wrap font-sans mt-1">{r.answer}</pre></details>}</>}</Card>)}</div>
      </>}
    </Page>
  );
}
