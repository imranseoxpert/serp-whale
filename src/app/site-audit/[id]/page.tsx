"use client";
import { use, useMemo, useState } from "react";
import { useReportKinds, ReportHeader } from "@/components/Reports";
import { api } from "@/components/api";
import { Page, Card, Stat, Tabs, Spinner, Empty, Badge, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type Severity = "error" | "warning" | "notice";
type Issue = { key: string; label: string; severity: Severity; count: number; site: boolean };
type Summary = { score?: number; crawl_progress?: string; crawl_status?: { pages_crawled?: number; pages_in_queue?: number; max_crawl_pages?: number }; domain?: { name?: string; cms?: string; server?: string; ip?: string; status?: string; crawl_start?: string; crawl_end?: string }; links?: { internal?: number; external?: number }; errors?: number; warnings?: number; notices?: number; issues?: Issue[] };
type PageRow = { url: string; status: number; score: number; depth: number; title: string | null; h1: string | null; description: string | null; words: number; inlinks: number; internal_links: number; external_links: number; load_ms: number; size: number; canonical: string | null; issues: string[] };
type Kinds = { page: PageRow; broken_link: { from: string; to: string; type: string; status: number; dofollow: boolean; anchor: string | null }; dup_title: { value: string; count: number; urls: string[] }; dup_desc: { value: string; count: number; urls: string[] }; non_indexable: { url: string; reason: string }; redirect: { loop: boolean; hops: { from: string; to: string; status: number }[] } };

const SEV: Record<Severity, { tone: "bad" | "warn" | undefined; label: string }> = { error: { tone: "bad", label: "Errors" }, warning: { tone: "warn", label: "Warnings" }, notice: { tone: undefined, label: "Notices" } };
/** Issues whose details live in their own tab rather than in the page list. */
const TAB_OF: Record<string, string> = { broken_links: "broken", duplicate_title: "dups", duplicate_description: "dups", redirect_chain: "redirects", redirect_loop: "redirects", non_indexable: "noindex" };

/** Length in characters as a person counts them (emoji and accents count once). */
const chars = (s: string | null | undefined) => (s ? [...s.trim()].length : 0);
/** Recommended lengths; outside them the count is highlighted. */
const RANGE = { title: [30, 65], description: [70, 160] } as const;

/** Checks computed here from the crawled pages (DataForSEO has no description-length check). */
const LOCAL: { key: string; label: string; severity: Severity; test: (p: PageRow) => boolean }[] = [
  { key: "description_too_long", label: `Meta description too long (over ${RANGE.description[1]} characters)`, severity: "warning", test: (p) => chars(p.description) > RANGE.description[1] },
  { key: "description_too_short", label: `Meta description too short (under ${RANGE.description[0]} characters)`, severity: "warning", test: (p) => chars(p.description) > 0 && chars(p.description) < RANGE.description[0] },
];

function Score({ value }: { value?: number }) {
  const v = value == null ? null : Math.round(value);
  const tone = v == null ? "text-muted" : v >= 90 ? "text-ok" : v >= 70 ? "text-warn" : "text-bad";
  const deg = ((v ?? 0) / 100) * 360;
  return (
    <div className="relative h-28 w-28 shrink-0 rounded-full" style={{ background: `conic-gradient(var(--brand) ${deg}deg, var(--line) 0deg)` }}>
      <div className="absolute inset-2 rounded-full bg-panel flex flex-col items-center justify-center">
        <div className={`text-3xl font-semibold tabular-nums ${tone}`}>{v ?? "–"}</div>
        <div className="text-[11px] text-muted uppercase tracking-wider">Health</div>
      </div>
    </div>
  );
}

/** Character count badge, amber outside the recommended range. */
function Len({ n, range }: { n: number; range: readonly [number, number] }) {
  const off = n > 0 && (n < range[0] || n > range[1]);
  return <span className={`ml-1.5 inline-block rounded px-1 text-[10px] font-medium tabular-nums ${off ? "bg-amber-100 text-amber-800" : "bg-gray-100 text-gray-600"}`} title={`${n} characters (recommended ${range[0]}–${range[1]})`}>{n}</span>;
}

const link = (u: unknown) => <a className="text-brand text-xs break-all hover:underline" href={String(u)} target="_blank" rel="noreferrer">{String(u)}</a>;

export default function AuditDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  // Every 10 s while crawling: large audits carry thousands of rows.
  const { data } = useReportKinds<Kinds>(id, ["page", "broken_link", "dup_title", "dup_desc", "non_indexable", "redirect"], 10000);
  const [tab, setTab] = useState("issues");
  const [issue, setIssue] = useState<string | null>(null);
  const [sev, setSev] = useState<Severity | null>(null);
  const s = (data?.summary ?? {}) as Summary;
  const k = data?.byKind;
  const allPages = useMemo(() => k?.page ?? [], [k]);
  const local = useMemo(() => LOCAL.map((c) => ({ ...c, count: allPages.filter(c.test).length, site: false })).filter((c) => c.count > 0), [allPages]);
  const pages = useMemo(() => {
    if (!issue) return allPages;
    const check = LOCAL.find((c) => c.key === issue);
    return allPages.filter((p) => (check ? check.test(p) : p.issues?.includes(issue)));
  }, [allPages, issue]);
  if (!data) return <Spinner />;
  const running = data.status === "running" || data.status === "pending";
  const crawled = s.crawl_status?.pages_crawled ?? 0;
  const issues: Issue[] = [...(s.issues ?? []), ...local.map(({ key, label, severity, count }) => ({ key, label, severity, count, site: false }))];
  const bySev = (v: Severity) => issues.filter((i) => i.severity === v).length;
  const label = (key: string) => issues.find((i) => i.key === key)?.label ?? key;
  const open = (i: Issue) => { if (i.site) return; const t = TAB_OF[i.key] ?? "pages"; setIssue(t === "pages" ? i.key : null); setTab(t); };
  const showSev = (v: Severity) => { setSev(v); setIssue(null); setTab("issues"); };
  const goTab = (t: string) => { setTab(t); setIssue(null); setSev(null); };
  const cfg = data.config as Record<string, unknown>;
  const listMode = cfg.source === "urls";
  const SOURCE_LABEL: Record<string, string> = { website: "website crawl", robots: "robots.txt sitemap", sitemap: "custom sitemap", urls: "imported URLs" };
  const crawlOnly = "Only available for crawls (Website or sitemap), not for imported URL lists.";
  const soFar = running && allPages.length > 0 ? <div className="mb-3 text-xs text-muted">Crawl in progress: showing what has been crawled so far. This updates every few seconds.</div> : null;
  const waiting = (what: string) => (running ? `No ${what} found yet. Results appear here while the crawl runs.` : null);
  const dups = [...(k?.dup_title ?? []).map((d) => ({ ...d, kind: "Title" })), ...(k?.dup_desc ?? []).map((d) => ({ ...d, kind: "Description" }))];
  const sevs = (["error", "warning", "notice"] as const).filter((v) => !sev || v === sev);
  return (
    <Page title={data.name} desc={`Site audit of ${String(cfg.target ?? "")} · ${SOURCE_LABEL[String(cfg.source ?? "website")] ?? "website crawl"}${cfg.subdomains && !listMode ? " · including subdomains" : ""}${cfg.sitemap_url ? ` · ${String(cfg.sitemap_url)}` : ""}`}>
      <ReportHeader r={data} onCancel={() => api(`/api/reports/${id}`, { method: "PATCH", body: { cancel: true } })} />
      <div className="grid lg:grid-cols-[auto_1fr] gap-4 mb-4">
        <Card className="flex items-center gap-5">
          <Score value={s.score} />
          <div className="text-sm space-y-1">
            <button type="button" onClick={() => goTab("pages")} className="block text-left hover:text-brand-ink">
              <span className="text-muted">{listMode ? "URLs checked" : "Pages crawled"}</span> <b className="tabular-nums underline decoration-dotted underline-offset-2">{fmt(crawled)}</b>
              {running && s.crawl_status?.pages_in_queue ? <span className="text-muted"> · {fmt(s.crawl_status.pages_in_queue)} queued</span> : null}
            </button>
            {s.domain?.cms && <div><span className="text-muted">CMS</span> {s.domain.cms}</div>}
            {s.domain?.server && <div><span className="text-muted">Server</span> {s.domain.server}</div>}
            {s.domain?.status && s.domain.status !== "no_errors" && <div className="text-bad">Crawler: {s.domain.status.replaceAll("_", " ")}</div>}
            {running && <div className="text-muted text-xs">Crawling… results fill in as pages are crawled.</div>}
          </div>
        </Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Errors" value={fmt(bySev("error"))} tone={bySev("error") ? "bad" : undefined} sub="issue types · view" onClick={() => showSev("error")} active={tab === "issues" && sev === "error"} />
          <Stat label="Warnings" value={fmt(bySev("warning"))} tone={bySev("warning") ? "warn" : undefined} sub="issue types · view" onClick={() => showSev("warning")} active={tab === "issues" && sev === "warning"} />
          <Stat label="Notices" value={fmt(bySev("notice"))} sub="issue types · view" onClick={() => showSev("notice")} active={tab === "issues" && sev === "notice"} />
          <Stat label="Links" value={fmt(s.links?.internal)} sub={`internal · ${fmt(s.links?.external)} external · broken`} onClick={() => goTab("broken")} active={tab === "broken"} />
        </div>
      </div>
      <Tabs value={tab} onChange={goTab} tabs={[
        { id: "issues", label: `Issues (${issues.length})` }, { id: "pages", label: `Pages (${fmt(allPages.length)})` },
        { id: "broken", label: `Broken links (${fmt(k?.broken_link?.length ?? 0)})` }, { id: "dups", label: `Duplicates (${fmt(dups.length)})` },
        { id: "redirects", label: `Redirects (${fmt(k?.redirect?.length ?? 0)})` }, { id: "noindex", label: `Non-indexable (${fmt(k?.non_indexable?.length ?? 0)})` },
      ]} />
      {tab === "issues" && (issues.length === 0 ? <Empty>{running ? "Issues appear as pages are crawled." : "No issues found."}</Empty> : (
        <div className="grid gap-4">
          {sev && <div className="flex items-center gap-2 text-sm"><Badge tone={SEV[sev].tone}>{SEV[sev].label} only</Badge><button className="text-xs text-muted hover:text-ink" onClick={() => setSev(null)}>Show all issues</button></div>}
          {sevs.map((v) => {
            const list = issues.filter((i) => i.severity === v);
            if (!list.length) return sev ? <Empty key={v}>No {SEV[v].label.toLowerCase()}{running ? " so far" : ""}.</Empty> : null;
            return (
              <Card key={v} title={<span className="flex items-center gap-2"><Badge tone={SEV[v].tone}>{list.length}</Badge>{SEV[v].label}</span>}>
                <div className="divide-y divide-[var(--line)]">
                  {list.map((i) => (
                    <button key={i.key} onClick={() => open(i)} disabled={i.site} className="group w-full flex items-center gap-3 py-2 text-left text-sm enabled:hover:text-brand-ink">
                      <span className={`h-2 w-2 rounded-full ${v === "error" ? "bg-bad" : v === "warning" ? "bg-warn" : "bg-muted"}`} />
                      <span className="flex-1">{i.label}</span>
                      <span className={`tabular-nums ${i.site ? "text-muted" : "text-brand-ink underline decoration-dotted underline-offset-2 group-hover:decoration-solid"}`}>{i.site ? "site-wide" : `${fmt(i.count)} ${i.key === "broken_links" ? (i.count === 1 ? "link" : "links") : i.count === 1 ? "page" : "pages"}`}</span>
                    </button>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      ))}
      {tab === "pages" && <Card>
        {soFar}
        {issue && <div className="mb-3 flex items-center gap-2 text-sm"><Badge tone="warn">{label(issue)}</Badge><span className="text-xs text-muted">{fmt(pages.length)} pages</span><button className="text-xs text-muted hover:text-ink" onClick={() => setIssue(null)}>Show all pages</button></div>}
        {!allPages.length ? <Empty>{waiting("pages") ?? "No pages."}</Empty> : <DataTable rows={pages} rowKey={(r) => r.url} csvName={`${data.name}-pages.csv`} columns={[
          { key: "url", label: "URL", render: (r) => link(r.url) },
          { key: "status", label: "Status", numeric: true, render: (r) => <span className={r.status >= 400 ? "text-bad" : r.status >= 300 ? "text-warn" : ""}>{r.status}</span> },
          { key: "title", label: "Title", render: (r) => <span className="text-xs">{r.title ? <>{r.title}<Len n={chars(r.title)} range={RANGE.title} /></> : <span className="text-bad">missing</span>}</span> },
          { key: "title_len", label: "Title chars", numeric: true, sortValue: (r) => chars(r.title), render: (r) => chars(r.title) || "–", csv: (r) => chars(r.title) },
          { key: "description", label: "Meta description", render: (r) => <span className="text-xs line-clamp-2 max-w-[340px]">{r.description ? <>{r.description}<Len n={chars(r.description)} range={RANGE.description} /></> : <span className="text-bad">missing</span>}</span> },
          { key: "description_len", label: "Desc. chars", numeric: true, sortValue: (r) => chars(r.description), render: (r) => chars(r.description) || "–", csv: (r) => chars(r.description) },
          { key: "h1", label: "H1", render: (r) => <span className="text-xs">{r.h1 ? <>{r.h1}<span className="ml-1.5 text-[10px] text-muted tabular-nums">{chars(r.h1)}</span></> : <span className="text-bad">missing</span>}</span> },
          { key: "score", label: "Score", numeric: true, render: (r) => fmt(r.score) },
          { key: "words", label: "Words", numeric: true, render: (r) => fmt(r.words) },
          { key: "depth", label: "Depth", numeric: true },
          { key: "inlinks", label: "Inlinks", numeric: true },
          { key: "load_ms", label: "Load (ms)", numeric: true, render: (r) => fmt(r.load_ms) },
          { key: "issues", label: "Issues", numeric: true, sortValue: (r) => r.issues?.length ?? 0, render: (r) => <span title={(r.issues ?? []).map(label).join("\n")}>{r.issues?.length ?? 0}</span>, csv: (r) => (r.issues ?? []).join("|") },
        ]} />}
      </Card>}
      {tab === "broken" && <Card>{soFar}{!k?.broken_link?.length ? <Empty>{listMode ? crawlOnly : waiting("broken links") ?? "No broken links found."}</Empty> : <DataTable rows={k.broken_link} csvName={`${data.name}-broken-links.csv`} columns={[
        { key: "from", label: "Found on", render: (r) => link(r.from) }, { key: "to", label: "Broken URL", render: (r) => link(r.to) },
        { key: "status", label: "Status", numeric: true, render: (r) => <span className="text-bad">{r.status}</span> }, { key: "type", label: "Type" },
        { key: "anchor", label: "Anchor", render: (r) => <span className="text-xs">{r.anchor ?? "–"}</span> },
      ]} />}</Card>}
      {tab === "dups" && <Card>{soFar}{!dups.length ? <Empty>{waiting("duplicates") ?? "No duplicate titles or descriptions."}</Empty> : <DataTable rows={dups} csvName={`${data.name}-duplicates.csv`} columns={[
        { key: "kind", label: "Tag" },
        { key: "value", label: "Duplicated text", render: (r) => <span className="text-xs">{r.value}<Len n={chars(r.value)} range={r.kind === "Title" ? RANGE.title : RANGE.description} /></span> },
        { key: "count", label: "Pages", numeric: true }, { key: "urls", label: "URLs", render: (r) => <div className="space-y-0.5">{r.urls.slice(0, 5).map((u) => <div key={u}>{link(u)}</div>)}{r.urls.length > 5 && <div className="text-xs text-muted">+{r.urls.length - 5} more</div>}</div>, csv: (r) => r.urls.join("|") },
      ]} />}</Card>}
      {tab === "redirects" && <Card>{soFar}{!k?.redirect?.length ? <Empty>{listMode ? crawlOnly : waiting("redirect chains") ?? "No redirect chains."}</Empty> : <DataTable rows={k.redirect} csvName={`${data.name}-redirects.csv`} columns={[
        { key: "loop", label: "Type", render: (r) => r.loop ? <Badge tone="bad">loop</Badge> : <Badge tone="warn">chain</Badge> },
        { key: "hops", label: "Chain", sortValue: (r) => r.hops.length, render: (r) => <div className="text-xs space-y-0.5">{r.hops.map((h, i) => <div key={i}><span className="text-muted">{h.status}</span> {link(h.from)} → {link(h.to)}</div>)}</div>, csv: (r) => r.hops.map((h) => `${h.from} -> ${h.to} (${h.status})`).join(" | ") },
      ]} />}</Card>}
      {tab === "noindex" && <Card>{soFar}{!k?.non_indexable?.length ? <Empty>{listMode ? crawlOnly : waiting("non-indexable pages") ?? "Every crawled page can be indexed."}</Empty> : <DataTable rows={k.non_indexable} csvName={`${data.name}-non-indexable.csv`} columns={[
        { key: "url", label: "URL", render: (r) => link(r.url) }, { key: "reason", label: "Reason", render: (r) => String(r.reason ?? "").replaceAll("_", " ") },
      ]} />}</Card>}
    </Page>
  );
}
