"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Stat, fmt, Toggle } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
export default function Sitemap() {
  const [url, setUrl] = useState(""); const [follow, setFollow] = useState(true); const [res, setRes] = useState<{ urls: { loc: string; lastmod?: string; source: string }[]; sitemaps: string[]; type: string; errors: string[] } | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setErr(null); try { setRes(await api("/api/sitemap-extractor", { body: { url, followIndex: follow } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <Page title="Sitemap Extractor" desc="All URLs from XML sitemaps, sitemap indexes (recursive), gzipped sitemaps, RSS/Atom feeds and HTML sitemaps. Free.">
    <Card className="mb-4"><div className="flex flex-wrap items-end gap-3"><Field label="Sitemap URL" className="flex-1"><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/sitemap.xml" onKeyDown={(e) => e.key === "Enter" && run()} /></Field><Toggle checked={follow} onChange={setFollow} label="Follow sitemap indexes" /><Button variant="primary" loading={busy} onClick={run} disabled={!url}>Extract</Button></div><ErrorBox error={err} /></Card>
    {res && <><div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat label="URLs" value={fmt(res.urls.length)} /><Stat label="Type" value={<span className="text-base">{res.type}</span>} /><Stat label="Child sitemaps" value={res.sitemaps.length} /><Stat label="Errors" value={res.errors.length} tone={res.errors.length ? "bad" : undefined} /></div>{res.errors.length > 0 && <div className="text-xs text-bad mb-2">{res.errors.join(" · ")}</div>}<Card><DataTable rows={res.urls} rowKey={(r) => r.loc} csvName="sitemap-urls.csv" pageSize={100} columns={[{ key: "loc", label: "URL", render: (r) => <a className="text-brand text-xs break-all" href={r.loc} target="_blank" rel="noreferrer">{r.loc}</a> }, { key: "lastmod", label: "Last modified", render: (r) => <span className="text-xs">{r.lastmod?.slice(0, 10) ?? "–"}</span> }, { key: "source", label: "Source sitemap", render: (r) => <span className="text-xs text-muted">{r.source}</span> }]} /></Card></>}
  </Page>;
}
