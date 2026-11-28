"use client";
import { useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle, Stat, Badge, Spinner, Empty, fmt, money } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, Legend } from "recharts";

type Row = { url: string; domain: string; title: string | null; snippet: string | null; date: string | null; sentiment: "positive" | "negative" | "neutral" | null; domain_rank: number | null; url_rank: number | null; spam_score: number | null; page_type: string | null; country: string | null; language: string | null };
type Res = {
  keyword: string; total: number; rows: Row[]; cost: number;
  summary: { total: number; rank: number; top_domains: { domain: string; count: number }[] | null; sentiment: Record<string, number> | null; emotions: Record<string, number> | null; page_types: Record<string, number> | null; countries: Record<string, number> | null };
  trend: { date: string; total: number; positive: number | null; negative: number | null; neutral: number | null }[];
};

const TYPES = ["", "blogs", "news", "ecommerce", "message-boards", "organization"];
const TONE: Record<string, "ok" | "bad" | undefined> = { positive: "ok", negative: "bad" };

export default function ContentExplorer() {
  const [keyword, setKeyword] = useState("");
  const [exact, setExact] = useState(false);
  const [onePer, setOnePer] = useState(true);
  const [type, setType] = useState("");
  const [sort, setSort] = useState("relevance");
  const [res, setRes] = useState<Res | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try { setRes(await api<Res>("/api/content-explorer", { body: { keyword, exact, one_per_domain: onePer, page_type: type, sort, limit: 200 } })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const sent = res?.summary.sentiment ?? {};
  const sentTotal = (sent.positive ?? 0) + (sent.negative ?? 0) + (sent.neutral ?? 0);
  const share = (k: string) => (sentTotal ? `${Math.round((100 * (sent[k] ?? 0)) / sentTotal)}%` : "–");
  return (
    <Page title="Content Explorer" desc="Find pages that mention any topic or brand across the web: who writes about it, when, with what sentiment, and how mentions trend over time. Also works for brand monitoring (DataForSEO Content Analysis).">
      <Card className="mb-4">
        <div className="grid md:grid-cols-[2fr_1fr_1fr_auto] gap-3 items-end">
          <Field label="Topic, phrase or brand"><input className="input" placeholder="oud perfume" value={keyword} onChange={(e) => setKeyword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && keyword && run()} /></Field>
          <Field label="Page type"><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map((t) => <option key={t} value={t}>{t ? t.replace("-", " ") : "All types"}</option>)}</select></Field>
          <Field label="Sort by"><select className="input" value={sort} onChange={(e) => setSort(e.target.value)}><option value="relevance">Relevance</option><option value="date">Newest</option><option value="rank">Domain rank</option></select></Field>
          <Button variant="primary" loading={busy} disabled={!keyword.trim()} onClick={run}>Explore</Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-4 items-center">
          <Toggle checked={exact} onChange={setExact} label="Exact phrase (use for brands)" />
          <Toggle checked={onePer} onChange={setOnePer} label="One result per domain" />
          <span className="text-xs text-muted">About $0.08 per search (cached for 24 hours).</span>
        </div>
        <ErrorBox error={err} />
      </Card>
      {busy && !res && <Spinner label="Searching the content index…" />}
      {res && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
            <Stat label="Mentions" value={fmt(res.summary.total ?? res.total)} sub={`cost ${money(res.cost, 3)}`} />
            <Stat label="Positive" value={share("positive")} tone="ok" />
            <Stat label="Negative" value={share("negative")} tone="bad" />
            <Stat label="Neutral" value={share("neutral")} />
            <Stat label="Top domains" value={fmt(res.summary.top_domains?.length ?? 0)} sub="listed below" />
          </div>
          <div className="grid lg:grid-cols-[2fr_1fr] gap-4 mb-4">
            <Card title="Mentions per month (last 12 months)">
              {res.trend.length === 0 ? <Empty>No trend data.</Empty> : (
                <ResponsiveContainer width="100%" height={240}>
                  <AreaChart data={res.trend.map((t) => ({ ...t, m: t.date?.slice(0, 7) }))}>
                    <XAxis dataKey="m" fontSize={11} /><YAxis fontSize={11} width={48} /><Tooltip /><Legend />
                    <Area type="monotone" dataKey="total" name="All mentions" stroke="var(--brand)" fill="var(--brand)" fillOpacity={0.15} />
                    <Area type="monotone" dataKey="negative" name="Negative" stroke="var(--bad)" fill="var(--bad)" fillOpacity={0.12} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </Card>
            <Card title="Top domains">
              <div className="space-y-1.5 text-sm">
                {(res.summary.top_domains ?? []).map((d) => (
                  <div key={d.domain} className="flex items-center gap-2">
                    <span className="flex-1 truncate">{d.domain}</span>
                    <span className="tabular-nums text-muted">{fmt(d.count)}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <Card title={`Pages (${fmt(res.rows.length)} of ${fmt(res.total)})`}>
            <DataTable rows={res.rows} rowKey={(r) => r.url} csvName={`content-${res.keyword}.csv`} columns={[
              { key: "title", label: "Page", render: (r) => <div className="max-w-[520px]"><a className="font-medium text-sm hover:text-brand-ink" href={r.url} target="_blank" rel="noreferrer">{r.title || r.url}</a><div className="text-xs text-muted truncate">{r.domain}</div>{r.snippet && <div className="text-xs text-muted line-clamp-2 mt-0.5">{r.snippet}</div>}</div>, csv: (r) => r.title },
              { key: "url", label: "URL", hidden: true, csv: (r) => r.url },
              { key: "date", label: "Published", render: (r) => <span className="text-xs whitespace-nowrap">{r.date?.slice(0, 10) ?? "–"}</span> },
              { key: "sentiment", label: "Sentiment", render: (r) => r.sentiment ? <Badge tone={TONE[r.sentiment]}>{r.sentiment}</Badge> : "–" },
              { key: "domain_rank", label: "Domain rank", numeric: true },
              { key: "page_type", label: "Type", render: (r) => <span className="text-xs">{r.page_type ?? "–"}</span> },
              { key: "country", label: "Country", render: (r) => <span className="text-xs">{r.country ?? "–"}</span> },
            ]} />
          </Card>
        </>
      )}
    </Page>
  );
}
