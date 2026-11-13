"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { ReportsIndex } from "@/components/Reports";
import { KeywordUpload, type KwUp } from "@/components/KeywordUpload";
import { LocLang, type Loc } from "@/components/pickers";

export default function Semantic() {
  const router = useRouter();
  const [kws, setKws] = useState<KwUp[]>([]);
  const [name, setName] = useState("");
  const [threshold, setThreshold] = useState(0.82);
  const [model, setModel] = useState("");
  const [metrics, setMetrics] = useState(false);
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ id: number }>("/api/semantic-clustering", { body: { name, keywords: kws, threshold, model: model || undefined, check_metrics: metrics, location_code: loc?.location_code, language_code: lang } }); router.push(`/semantic-clustering/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Page title="Semantic Keyword Clustering" desc="Group keywords by meaning using embeddings (OpenAI, OpenRouter or a fully local Ollama model). No per-keyword SERP cost, no size limit, any language the model supports. Embeddings are cached so re-clustering is instant.">
      <Card className="mb-4">
        <KeywordUpload onChange={setKws} stashKey="semantic-clustering" />
        <div className="grid md:grid-cols-4 gap-3 mt-3">
          <Field label="Report name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Similarity threshold (0.5–0.95)" hint="Higher = tighter clusters. 0.80–0.85 works for most English lists."><input className="input" type="number" step={0.01} min={0.5} max={0.98} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} /></Field>
          <Field label="Embedding model" hint="Blank = default from Settings. Examples: openai:text-embedding-3-large, ollama:nomic-embed-text, ollama:bge-m3 (multilingual)"><input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="default" /></Field>
          <div className="pt-5"><Toggle checked={metrics} onChange={setMetrics} label="Check search volume (DataForSEO)" /></div>
          {metrics && <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} />}
        </div>
        <ErrorBox error={err} />
        <div className="mt-3"><Button variant="primary" loading={busy} disabled={!kws.length} onClick={run}>Cluster {kws.length.toLocaleString()} keywords</Button></div>
      </Card>
      <ReportsIndex tool="semantic-clustering" basePath="/semantic-clustering" summaryCols={[{ label: "Clusters", value: (r) => r.summary.clusters != null ? `${r.summary.clusters} (${r.summary.singletons} singles)` : "" }]} />
    </Page>
  );
}
