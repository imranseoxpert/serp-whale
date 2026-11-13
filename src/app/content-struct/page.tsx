"use client";
import { useState } from "react";
import { Page, Field, Toggle } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";
export default function ContentStruct() {
  const [bulk, setBulk] = useState(false); const [group, setGroup] = useState(""); const [exclude, setExclude] = useState("youtube.com\nreddit.com\nquora.com\npinterest.com"); const [top, setTop] = useState(20); const [method, setMethod] = useState("dfs");
  return <Page title="Content Struct" desc="Scrapes headings, metadata and main content from the top-20 Google results for your keyword, lets you build an outline by picking competitor headings, or generates one with AI (OpenAI, Anthropic, Gemini, OpenRouter or local Ollama).">
    <KeywordJobForm endpoint="/api/content-struct" basePath="/content-struct" stashKey="content-struct" device submitLabel="Scrape top results" extraValues={{ group, exclude, top, method }} estimate={(n) => `~$${(n * 0.002 * Math.ceil((top + 10) / 10)).toFixed(3)} SERPs + free scraping`} extra={<><Toggle checked={bulk} onChange={setBulk} label="Bulk mode (several keywords, grouped)" />{bulk && <Field label="Group name"><input className="input" value={group} onChange={(e) => setGroup(e.target.value)} /></Field>}<Field label="Excluded domains"><textarea className="input h-20 text-xs" value={exclude} onChange={(e) => setExclude(e.target.value)} /></Field><Field label="Top N results"><input className="input" type="number" min={5} max={30} value={top} onChange={(e) => setTop(Number(e.target.value))} /></Field><Field label="Scrape SERP with"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="dfs">DataForSEO SERP API</option><option value="own_ip">My own IP</option><option value="proxies">Proxies</option></select></Field></>} />
    <ReportsIndex tool="content-struct" basePath="/content-struct" summaryCols={[{ label: "Group", value: (r) => String(r.config.group ?? "") }]} />
  </Page>;
}
