"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ReportsIndex } from "@/components/Reports";
import { KeywordUpload, type KwUp } from "@/components/KeywordUpload";
import { METRIC_SOURCES } from "@/lib/shared/metrics";

export default function SerpClustering() {
  const router = useRouter();
  const [kws, setKws] = useState<KwUp[]>([]);
  const [name, setName] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [device, setDevice] = useState("desktop");
  const [threshold, setThreshold] = useState(4);
  const [algo, setAlgo] = useState("balanced");
  const [strategy, setStrategy] = useState("volume");
  const [mode, setMode] = useState("live");
  const [priority, setPriority] = useState(1);
  const [metrics, setMetrics] = useState(true);
  const [source, setSource] = useState("");
  const [reuse, setReuse] = useState(30);
  const [twins, setTwins] = useState(false);
  const [method, setMethod] = useState("dfs");
  const [target, setTarget] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const twinGroups = (() => { const m = new Map<string, number>(); for (const k of kws) { const t = k.keyword.split(/\s+/).sort().join(" "); m.set(t, (m.get(t) ?? 0) + 1); } return Array.from(m.values()).filter((n) => n > 1).reduce((s, n) => s + n - 1, 0); })();
  const serpCost = method === "dfs" ? (kws.length - (twins ? twinGroups : 0)) * (mode === "live" ? 0.002 : priority === 2 ? 0.0012 : 0.0006) : 0;
  const run = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ id: number }>("/api/serp-clustering", { body: { name, keywords: kws, location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang, device, threshold, algo, strategy, mode, priority, check_metrics: metrics, source: source || undefined, reuse_days: reuse, twins, method, target_domain: target || undefined } }); router.push(`/serp-clustering/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Page title="SERP Clustering" desc="Group keywords that share Google results. Default, Strict and Balanced Strict algorithms, 3–7 shared-URL threshold, word-order twin reuse, live or queued DataForSEO SERPs. Re-cluster for free from saved SERPs.">
      <Card className="mb-4">
        <KeywordUpload onChange={setKws} stashKey="serp-clustering" />
        <div className="grid md:grid-cols-4 gap-3 mt-3">
          <Field label="Report name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} device={device} setDevice={setDevice} />
          <Field label="Similar results on SERPs (3–7)" hint="Keywords cluster when they share at least this many top-10 URLs. 4 recommended."><input className="input" type="number" min={3} max={7} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} /></Field>
          <Field label="Algorithm" hint={algo === "default" ? "Members share X URLs with the primary keyword. Broad topic clusters, fastest." : algo === "strict" ? "Every member shares X URLs with every other member. Tight clusters, many singletons." : "100% match for 2–5 members, 80% for 6–10, 60% for 11+. Recommended."}><select className="input" value={algo} onChange={(e) => setAlgo(e.target.value)}><option value="default">Default</option><option value="strict">Strict</option><option value="balanced">Balanced Strict</option></select></Field>
          <Field label="Primary keyword by"><select className="input" value={strategy} onChange={(e) => setStrategy(e.target.value)}><option value="volume">Highest search volume</option><option value="cpc">Highest CPC</option></select></Field>
          <Field label="Scrape SERP with"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="dfs">DataForSEO SERP API</option><option value="own_ip">My own IP (≤100 keywords)</option><option value="proxies">Proxies</option></select></Field>
          {method === "dfs" && <Field label="DataForSEO mode"><select className="input" value={mode} onChange={(e) => setMode(e.target.value)}><option value="live">Live (~$0.002/kw, instant)</option><option value="queue">Queue (standard $0.0006/kw or high $0.0012/kw)</option></select></Field>}
          {method === "dfs" && mode === "queue" && <Field label="Queue priority"><select className="input" value={priority} onChange={(e) => setPriority(Number(e.target.value))}><option value={1}>Standard (up to hours)</option><option value={2}>High (minutes)</option></select></Field>}
          <Field label="Reuse saved SERP data for N days" hint="0 always scrapes fresh"><input className="input" type="number" value={reuse} onChange={(e) => setReuse(Number(e.target.value))} /></Field>
          <Field label="Target domain (optional)" hint="Shows your ranks per cluster"><input className="input" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="example.com" /></Field>
          <div className="flex flex-col gap-2 pt-5"><Toggle checked={metrics} onChange={setMetrics} label="Check keyword metrics (fills missing volume/CPC)" /><Toggle checked={twins} onChange={setTwins} label={`Reuse SERPs for word-order twins (${twinGroups} twins found)`} /></div>
          {metrics && <Field label="Metrics source"><select className="input" value={source} onChange={(e) => setSource(e.target.value)}><option value="">Default</option>{METRIC_SOURCES.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>}
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!kws.length} onClick={run}>Cluster {kws.length.toLocaleString()} keywords</Button><span className="text-xs text-muted">Estimated SERP cost ${serpCost.toFixed(3)}{metrics ? " + metrics" : ""} (cached SERPs are free)</span></div>
      </Card>
      <ReportsIndex tool="serp-clustering" basePath="/serp-clustering" summaryCols={[{ label: "Clusters", value: (r) => r.summary.clusters != null ? `${r.summary.clusters} (${r.summary.unclustered} unclustered)` : "" }, { label: "Algo", value: (r) => `${r.config.algo} / ${r.config.threshold}` }]} />
    </Page>
  );
}
