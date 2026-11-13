"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Stat, money } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";

type Item = { position: number; url: string | null; domain: string | null; title: string | null };
type Res = { a: { keyword: string; items: Item[]; features: string[]; check_url?: string }; b: { keyword: string; items: Item[]; features: string[]; check_url?: string }; commonUrls: { url: string; a: number; b: number }[]; commonDomains: string[]; similarity: number; cost: number; verdict: string };

export default function SerpSimilarity() {
  const [a, setA] = useState(""); const [b, setB] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en"); const [device, setDevice] = useState("desktop");
  const [method, setMethod] = useState("dfs"); const [top, setTop] = useState(10);
  const [res, setRes] = useState<Res | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setErr(null); try { setRes(await api<Res>("/api/serp-similarity", { body: { a, b, location_code: loc?.location_code, language_code: lang, device, method, top } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const common = new Set(res?.commonUrls.map((c) => c.url));
  return (
    <Page title="SERP Similarity" desc="Compare the top results of two keywords. Four or more shared URLs usually means one page can target both.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-6 gap-3 items-end">
          <Field label="Keyword A"><input className="input" value={a} onChange={(e) => setA(e.target.value)} /></Field>
          <Field label="Keyword B"><input className="input" value={b} onChange={(e) => setB(e.target.value)} /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} device={device} setDevice={setDevice} />
          <Field label="Top N"><select className="input" value={top} onChange={(e) => setTop(Number(e.target.value))}>{[10, 20, 30, 50].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
          <Field label="Source"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="dfs">DataForSEO</option><option value="own_ip">Own IP</option><option value="proxies">Proxies</option></select></Field>
          <Button variant="primary" loading={busy} onClick={run} disabled={!a || !b}>Compare</Button>
        </div>
        <ErrorBox error={err} />
      </Card>
      {res && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <Stat label="Shared URLs" value={res.commonUrls.length} sub={`of top ${top}`} tone={res.commonUrls.length >= 4 ? "ok" : res.commonUrls.length >= 2 ? "warn" : "bad"} />
            <Stat label="Similarity" value={(res.similarity * 100).toFixed(0) + "%"} />
            <Stat label="Shared domains" value={res.commonDomains.length} />
            <Stat label="Verdict" value={<span className="text-base">{res.verdict}</span>} sub={`cost ${money(res.cost, 4)}`} />
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            {[res.a, res.b].map((side) => (
              <Card key={side.keyword} title={<span>{side.keyword} <span className="text-xs text-muted">{side.features.filter((f) => f !== "organic").join(", ")}</span></span>}>
                <ol className="text-sm">{side.items.map((it) => <li key={it.position} className={`flex gap-2 py-1 border-b border-line ${it.url && common.has(it.url) ? "bg-teal-50" : ""}`}><span className="w-6 text-muted">{it.position}</span><div className="min-w-0"><a className="text-brand hover:underline" href={it.url ?? "#"} target="_blank" rel="noreferrer">{it.title || it.url}</a><div className="text-xs text-muted truncate">{it.url}</div></div></li>)}</ol>
              </Card>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
