"use client";
import { useState } from "react";
import { Page, Field } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";
import { serpCost } from "@/lib/shared/metrics";

export default function SerpExtractor() {
  const [depth, setDepth] = useState(10);
  const [method, setMethod] = useState("dfs");
  const [engine, setEngine] = useState("google");
  return (
    <Page title="SERP Extractor" desc="Extract Google results for many keywords, then analyze ranking URLs (Page Rank, Domain Rank, backlinks, referring domains, traffic, keywords) and filter keywords by competitor strength.">
      <KeywordJobForm endpoint="/api/serp-extractor" basePath="/serp-extractor" stashKey="serp-extractor" device extraValues={{ depth, method, engine }} estimate={(n) => method === "dfs" ? `~$${(n * serpCost(depth)).toFixed(3)} for SERPs` : "free (own IP)"} extra={<>
        <Field label="SERP depth (10–100)"><input className="input" type="number" min={10} max={100} step={10} value={depth} onChange={(e) => setDepth(Number(e.target.value))} /></Field>
        <Field label="Engine"><select className="input" value={engine} onChange={(e) => setEngine(e.target.value)}><option value="google">Google</option><option value="bing">Bing</option></select></Field>
        <Field label="Scrape SERP with"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="dfs">DataForSEO SERP API</option><option value="own_ip">My own IP</option><option value="proxies">Proxies</option></select></Field>
      </>} />
      <ReportsIndex tool="serp-extractor" basePath="/serp-extractor" summaryCols={[{ label: "Depth", value: (r) => String(r.config.depth ?? "") }]} />
    </Page>
  );
}
