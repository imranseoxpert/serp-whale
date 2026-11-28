"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle, fmt } from "@/components/ui";
import { ReportsIndex } from "@/components/Reports";

const SIZES = [100, 500, 1000, 5000, 10000];

export default function SiteAudit() {
  const router = useRouter();
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [pages, setPages] = useState(500);
  const [js, setJs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: number }>("/api/site-audit", { body: { target, name: name || undefined, max_pages: pages, js } });
      router.push(`/site-audit/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  // DataForSEO On-Page with resources loaded: $0.00045 per page (measured); JavaScript + browser rendering adds about $0.0055.
  const est = pages * (js ? 0.006 : 0.00045);
  return (
    <Page title="Site Audit" desc="Crawl a website and find technical SEO issues: broken links, redirects, duplicate titles, missing tags, slow and non-indexable pages, with a health score (DataForSEO On-Page).">
      <Card className="mb-4">
        <div className="grid md:grid-cols-4 gap-3 items-end">
          <Field label="Domain or start URL" className="md:col-span-2"><input className="input" placeholder="example.com" value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && target && run()} /></Field>
          <Field label="Pages to crawl"><select className="input" value={pages} onChange={(e) => setPages(Number(e.target.value))}>{SIZES.map((s) => <option key={s} value={s}>Up to {fmt(s)}</option>)}</select></Field>
          <Field label="Audit name (optional)"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Toggle checked={js} onChange={setJs} label="Render JavaScript (for React/Vue/Angular sites)" />
          <Button variant="primary" loading={busy} disabled={!target.trim()} onClick={run}>Start audit</Button>
          <span className="text-xs text-muted">Up to about ${est.toFixed(est < 0.1 ? 3 : 2)}. Small sites finish in a few minutes; you can leave this page.</span>
        </div>
        <ErrorBox error={err} />
      </Card>
      <ReportsIndex tool="site-audit" basePath="/site-audit" summaryCols={[
        { label: "Health", value: (r) => r.summary?.score != null ? `${Math.round(Number(r.summary.score))}/100` : "–" },
        { label: "Errors", value: (r) => fmt(r.summary?.errors) },
        { label: "Warnings", value: (r) => fmt(r.summary?.warnings) },
      ]} />
    </Page>
  );
}
