"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Spinner, fmt, money } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type Row = Record<string, unknown> & { domain: string; rank: number; competitor_count: number };

export default function BacklinkGap() {
  const [mine, setMine] = useState(""); const [comps, setComps] = useState(""); const [mode, setMode] = useState("any");
  const [res, setRes] = useState<{ rows: Row[]; targets: Record<string, string>; total: number; cost: number } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const run = async () => { setBusy(true); setErr(null); try { setRes(await api("/api/backlink-gap", { body: { mine, competitors: comps.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), mode, limit: 500 } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const keys = Object.keys(res?.targets ?? {});
  return (
    <Page title="Backlink Gap" desc="Referring domains that link to your competitors but not to you. Intersection mode: linking to any competitor, or to all of them (strongest opportunities).">
      <Card className="mb-4">
        <div className="grid md:grid-cols-4 gap-3">
          <Field label="Your domain"><input className="input" value={mine} onChange={(e) => setMine(e.target.value)} placeholder="example.com" /></Field>
          <Field label="Competitors (one per line, up to 20)" className="md:col-span-2"><textarea className="input h-24" value={comps} onChange={(e) => setComps(e.target.value)} /></Field>
          <Field label="Mode"><select className="input" value={mode} onChange={(e) => setMode(e.target.value)}><option value="any">Links to any competitor</option><option value="all">Links to all competitors</option></select></Field>
        </div>
        <ErrorBox error={err} />
        <div className="mt-3"><Button variant="primary" loading={busy} onClick={run} disabled={!mine || !comps.trim()}>Find gap</Button></div>
      </Card>
      {busy && !res && <Spinner />}
      {res && <Card title={<span>{fmt(res.total)} referring domains · cost {money(res.cost, 3)}</span>}>
        <DataTable rows={res.rows} rowKey={(r) => r.domain} csvName={`backlink-gap-${mine}.csv`} defaultSort={{ key: "rank", dir: "desc" }} columns={[
          { key: "domain", label: "Referring domain", render: (r) => <a className="font-medium text-brand" href={`https://${r.domain}`} target="_blank" rel="noreferrer">{r.domain}</a> },
          { key: "rank", label: "Rank", numeric: true },
          { key: "competitor_count", label: "Links to", numeric: true, render: (r) => `${r.competitor_count}/${keys.length}` },
          ...keys.map((k) => ({ key: `c${k}`, label: res.targets[k], render: (r: Row) => { const c = r[`c${k}`] as { backlinks?: number; dofollow?: boolean; first_seen?: string } | undefined; return c ? <span className="text-xs">{fmt(c.backlinks)} link(s){c.dofollow ? "" : " · nofollow"}</span> : <span className="text-muted text-xs">–</span>; }, csv: (r: Row) => (r[`c${k}`] as { backlinks?: number } | undefined)?.backlinks ?? "" })),
        ]} />
      </Card>}
    </Page>
  );
}
