"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle, fmt } from "@/components/ui";
import { ReportsIndex } from "@/components/Reports";

export default function BacklinkAudit() {
  const router = useRouter();
  const [target, setTarget] = useState("");
  const [threshold, setThreshold] = useState(50);
  const [subs, setSubs] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: number }>("/api/backlink-audit", { body: { target, threshold, include_subdomains: subs } });
      router.push(`/backlink-audit/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Page title="Backlink Audit" desc="Find toxic referring domains and links by spam score, broken backlinks you can reclaim, and download a Google disavow file (DataForSEO Backlinks).">
      <Card className="mb-4">
        <div className="grid md:grid-cols-[2fr_1fr_auto] gap-3 items-end">
          <Field label="Your domain"><input className="input" placeholder="example.com" value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && target && run()} /></Field>
          <Field label={`Toxic from spam score ${threshold}`} hint="DataForSEO spam score, 0–100">
            <input type="range" min={10} max={90} step={5} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} className="w-full accent-[var(--brand)]" />
          </Field>
          <Button variant="primary" loading={busy} disabled={!target.trim()} onClick={run}>Audit backlinks</Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Toggle checked={subs} onChange={setSubs} label="Include subdomains" />
          <span className="text-xs text-muted">About $0.10–0.20 per audit (four Backlinks API calls, up to 1,000 rows each).</span>
        </div>
        <ErrorBox error={err} />
      </Card>
      <ReportsIndex tool="backlink-audit" basePath="/backlink-audit" summaryCols={[
        { label: "Toxic domains", value: (r) => fmt(r.summary?.toxic_domains) },
        { label: "Broken backlinks", value: (r) => fmt(r.summary?.broken_total) },
        { label: "Spam score", value: (r) => fmt(r.summary?.spam_score) },
      ]} />
    </Page>
  );
}
