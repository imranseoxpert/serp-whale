"use client";
import { useState } from "react";
import { Page, Field } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";

export default function Paa() {
  const [depth, setDepth] = useState(2);
  const [method, setMethod] = useState("dfs");
  return (
    <Page title="Bulk Google PAA" desc="People Also Ask questions for many keywords, expanded up to 4 layers deep with the source URL Google cites for each answer.">
      <KeywordJobForm endpoint="/api/paa" basePath="/paa" stashKey="paa" device extraValues={{ depth, method }} estimate={(n) => method === "dfs" ? `~$${(n * (0.002 + 0.00015 * depth * 4)).toFixed(3)}` : "free (own IP)"} extra={<>
        <Field label="Click depth (layers)"><select className="input" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>{[1, 2, 3, 4].map((d) => <option key={d} value={d}>{d}</option>)}</select></Field>
        <Field label="Scrape SERP with"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="dfs">DataForSEO SERP API</option><option value="own_ip">My own IP (slow, best-effort)</option><option value="proxies">Proxies</option></select></Field>
      </>} />
      <ReportsIndex tool="paa" basePath="/paa" summaryCols={[{ label: "Questions", value: (r) => String(r.summary.questions ?? "") }]} />
    </Page>
  );
}
