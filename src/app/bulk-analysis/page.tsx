"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ReportsIndex } from "@/components/Reports";

export default function BulkAnalysis() {
  const router = useRouter();
  const [targets, setTargets] = useState(""); const [name, setName] = useState("");
  const [opts, setOpts] = useState({ backlinks: true, referring_domains: true, ranks: true, spam: true, new_lost: false, traffic: true });
  const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en");
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const n = targets.split(/\r?\n/).filter((l) => l.trim()).length;
  const t = (k: keyof typeof opts, label: string) => <Toggle checked={opts[k]} onChange={(v) => setOpts({ ...opts, [k]: v })} label={label} />;
  const run = async () => { setBusy(true); setErr(null); try { const r = await api<{ id: number }>("/api/bulk-analysis", { body: { name, targets, ...opts, location_code: loc?.location_code, language_code: lang } }); router.push(`/bulk-analysis/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return (
    <Page title="Bulk Analysis" desc="Backlinks, referring domains, rank, spam score, new/lost links and organic traffic for up to 1,000 domains or URLs in one run.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-3 gap-3">
          <Field label="Domains or URLs (one per line, max 1,000)" className="md:row-span-2"><textarea className="input h-44 font-mono text-xs" value={targets} onChange={(e) => setTargets(e.target.value)} /><span className="text-xs text-muted">{n} targets</span></Field>
          <Field label="Report name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="flex flex-col gap-1.5">{t("backlinks", "Backlinks")}{t("referring_domains", "Referring domains")}{t("ranks", "Rank")}{t("spam", "Spam score")}{t("new_lost", "New & lost (30 days)")}{t("traffic", "Organic traffic & keywords (Labs)")}</div>
          {opts.traffic && <div className="grid gap-2"><LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly /></div>}
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!n} onClick={run}>Analyze</Button><span className="text-xs text-muted">~$0.02 per 1,000 targets per metric (bulk endpoints)</span></div>
      </Card>
      <ReportsIndex tool="bulk-analysis" basePath="/bulk-analysis" />
    </Page>
  );
}
