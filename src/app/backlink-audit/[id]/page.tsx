"use client";
import { use, useEffect, useMemo, useState } from "react";
import { useReportKinds, ReportHeader } from "@/components/Reports";
import { Page, Card, Stat, Tabs, Spinner, Empty, Badge, Button, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type Dom = { domain: string; spam: number; rank: number; backlinks: number; pages: number; first_seen: string };
type Link = { from: string; domain: string; to: string; status: number | null; spam: number; anchor: string | null; dofollow: boolean; rank: number; first_seen: string };
type Kinds = { toxic_domain: Dom; toxic_link: Link; broken: Link };
type Summary = { target?: string; threshold?: number; rank?: number; backlinks?: number; referring_domains?: number; spam_score?: number; broken_backlinks?: number; broken_pages?: number; toxic_domains?: number; toxic_links?: number; broken_total?: number };

const spamTone = (s: number): "bad" | "warn" | undefined => (s >= 70 ? "bad" : s >= 40 ? "warn" : undefined);
const link = (u: unknown) => <a className="text-brand text-xs break-all" href={String(u)} target="_blank" rel="noreferrer">{String(u)}</a>;

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function BacklinkAuditDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data } = useReportKinds<Kinds>(id, ["toxic_domain", "toxic_link", "broken"]);
  const [tab, setTab] = useState("domains");
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  const k = data?.byKind;
  const doms = useMemo(() => k?.toxic_domain ?? [], [k]);
  // Select every toxic domain once the list arrives; the user unticks the ones to keep.
  useEffect(() => {
    setSel(new Set(doms.map((d) => d.domain)));
  }, [doms]);
  /** Broken backlinks grouped by the page on your site they point to: the pages worth restoring or redirecting. */
  const lostPages = useMemo(() => {
    const m = new Map<string, { to: string; status: number | null; links: number; domains: Set<string>; best: number }>();
    for (const b of k?.broken ?? []) {
      const e = m.get(b.to) ?? { to: b.to, status: b.status, links: 0, domains: new Set<string>(), best: 0 };
      e.links += 1; e.domains.add(b.domain); e.best = Math.max(e.best, b.rank ?? 0);
      m.set(b.to, e);
    }
    return [...m.values()].map((e) => ({ to: e.to, status: e.status, links: e.links, domains: e.domains.size, best: e.best })).sort((a, b) => b.domains - a.domains);
  }, [k]);
  if (!data) return <Spinner />;
  const s = (data.summary ?? {}) as Summary;
  const target = String((data.config as Record<string, unknown>).target ?? "");
  const disavow = () => {
    const chosen = doms.filter((d) => sel.has(d.domain));
    const text = [`# Disavow file for ${target}, made with SERP Whale on ${new Date().toISOString().slice(0, 10)}`, `# ${chosen.length} domains with a DataForSEO spam score of ${s.threshold ?? ""} or more`, ...chosen.map((d) => `domain:${d.domain}`)].join("\n");
    download(`disavow-${target}.txt`, text + "\n");
  };
  return (
    <Page title={data.name} desc={`Backlink audit of ${target} · toxic from spam score ${s.threshold ?? "–"}`}>
      <ReportHeader r={data} />
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
        <Stat label="Backlinks" value={fmt(s.backlinks)} />
        <Stat label="Referring domains" value={fmt(s.referring_domains)} />
        <Stat label="Spam score" value={fmt(s.spam_score)} tone={spamTone(s.spam_score ?? 0)} sub="whole profile" />
        <Stat label="Toxic domains" value={fmt(s.toxic_domains)} tone={s.toxic_domains ? "bad" : undefined} />
        <Stat label="Toxic links" value={fmt(s.toxic_links)} tone={s.toxic_links ? "warn" : undefined} />
        <Stat label="Broken backlinks" value={fmt(s.broken_total ?? s.broken_backlinks)} sub={`${fmt(s.broken_pages)} broken pages`} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "domains", label: `Toxic domains (${fmt(doms.length)})` }, { id: "links", label: `Toxic links (${fmt(k?.toxic_link?.length ?? 0)})` },
        { id: "reclaim", label: `Pages to reclaim (${fmt(lostPages.length)})` }, { id: "broken", label: `Broken backlinks (${fmt(k?.broken?.length ?? 0)})` },
      ]} />
      {tab === "domains" && <Card>
        {!doms.length ? <Empty>{data.status === "done" ? "No referring domains at or above this spam score." : "Loading…"}</Empty> : <DataTable rows={doms} rowKey={(r) => r.domain} selectable selected={sel} onSelect={setSel} csvName={`toxic-domains-${target}.csv`}
          toolbar={<Button variant="primary" size="sm" disabled={!sel.size} onClick={disavow}>Download disavow file ({fmt(sel.size)})</Button>}
          defaultSort={{ key: "spam", dir: "desc" }} columns={[
            { key: "domain", label: "Domain", render: (r) => <span className="font-medium">{r.domain}</span> },
            { key: "spam", label: "Spam score", numeric: true, render: (r) => <Badge tone={spamTone(r.spam)}>{r.spam}</Badge> },
            { key: "rank", label: "Rank", numeric: true },
            { key: "backlinks", label: "Backlinks", numeric: true, render: (r) => fmt(r.backlinks) },
            { key: "first_seen", label: "First seen", render: (r) => <span className="text-xs">{r.first_seen?.slice(0, 10)}</span> },
          ]} />}
        {doms.length > 0 && <p className="text-xs text-muted mt-3">Untick domains you trust, then upload the file in Google Search Console's disavow tool. Disavow only links you are sure are harmful.</p>}
      </Card>}
      {tab === "links" && <Card>{!k?.toxic_link?.length ? <Empty>No toxic links.</Empty> : <DataTable rows={k.toxic_link} csvName={`toxic-links-${target}.csv`} defaultSort={{ key: "spam", dir: "desc" }} columns={[
        { key: "from", label: "Linking page", render: (r) => link(r.from) }, { key: "to", label: "Target", render: (r) => link(r.to) },
        { key: "spam", label: "Spam", numeric: true, render: (r) => <Badge tone={spamTone(r.spam)}>{r.spam}</Badge> },
        { key: "anchor", label: "Anchor", render: (r) => <span className="text-xs">{r.anchor || "–"}</span> },
        { key: "dofollow", label: "Follow", render: (r) => (r.dofollow ? "dofollow" : "nofollow") },
      ]} />}</Card>}
      {tab === "reclaim" && <Card>{!lostPages.length ? <Empty>No broken backlinks: every linked page on your site responds.</Empty> : <>
        <p className="text-xs text-muted mb-3">Pages on your site that other sites link to but that no longer work. Restore them or 301-redirect them to the closest live page to win those links back.</p>
        <DataTable rows={lostPages} rowKey={(r) => r.to} csvName={`reclaim-${target}.csv`} columns={[
          { key: "to", label: "Broken page on your site", render: (r) => link(r.to) },
          { key: "status", label: "Status", numeric: true, render: (r) => <span className="text-bad">{r.status ?? "–"}</span> },
          { key: "domains", label: "Linking domains", numeric: true }, { key: "links", label: "Backlinks", numeric: true },
          { key: "best", label: "Best link rank", numeric: true },
        ]} />
      </>}</Card>}
      {tab === "broken" && <Card>{!k?.broken?.length ? <Empty>No broken backlinks.</Empty> : <DataTable rows={k.broken} csvName={`broken-backlinks-${target}.csv`} columns={[
        { key: "from", label: "Linking page", render: (r) => link(r.from) }, { key: "to", label: "Broken target", render: (r) => link(r.to) },
        { key: "status", label: "Status", numeric: true }, { key: "rank", label: "Rank", numeric: true },
        { key: "anchor", label: "Anchor", render: (r) => <span className="text-xs">{r.anchor || "–"}</span> },
      ]} />}</Card>}
    </Page>
  );
}
