"use client";
import { use, useState } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Tabs, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

type Ad = { position: number; title: string; url: string; domain: string; description?: string; block: string };
type Row = { keyword: string; ads: Ad[]; ads_count: number; top: number; bottom: number; shopping: number; check_url?: string; organic_top3: string[] };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data } = useReport<Row>(id, "row");
  const [tab, setTab] = useState("keywords");
  if (!data) return <Spinner />;
  const adv = new Map<string, { domain: string; keywords: Set<string>; ads: number; posSum: number; top: number }>();
  for (const r of data.items) for (const a of r.ads) { const x = adv.get(a.domain) ?? { domain: a.domain, keywords: new Set(), ads: 0, posSum: 0, top: 0 }; x.keywords.add(r.keyword); x.ads++; x.posSum += a.position; if (a.block === "top") x.top++; adv.set(a.domain, x); }
  const advRows = Array.from(adv.values()).map((x) => ({ domain: x.domain, keywords: x.keywords.size, ads: x.ads, avg_pos: x.posSum / x.ads, top_share: x.top / x.ads }));
  const allAds = data.items.flatMap((r) => r.ads.map((a) => ({ keyword: r.keyword, ...a })));
  return (
    <Page title={data.name} desc={`${data.config.location_name} · ${data.config.device}`}>
      <ReportHeader r={data} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "keywords", label: "Keywords" }, { id: "advertisers", label: `Advertisers (${advRows.length})` }, { id: "ads", label: `All ads (${allAds.length})` }]} />
      {tab === "keywords" && <Card><DataTable rows={data.items} rowKey={(r) => r.keyword} csvName={`${data.name}.csv`} columns={[{ key: "keyword", label: "Keyword", render: (r) => <span className="font-medium">{r.keyword}</span> }, { key: "ads_count", label: "Ads", numeric: true }, { key: "top", label: "Top", numeric: true }, { key: "bottom", label: "Bottom", numeric: true }, { key: "shopping", label: "Shopping", numeric: true }, { key: "ads", label: "Advertisers", render: (r) => <span className="text-xs">{Array.from(new Set(r.ads.map((a) => a.domain))).join(", ")}</span>, csv: (r) => r.ads.map((a) => a.domain).join("|") }, { key: "check_url", label: "SERP", render: (r) => r.check_url ? <a className="text-brand text-xs" href={r.check_url} target="_blank" rel="noreferrer">preview</a> : "–" }]} /></Card>}
      {tab === "advertisers" && <Card><DataTable rows={advRows} rowKey={(r) => r.domain} defaultSort={{ key: "keywords", dir: "desc" }} csvName={`${data.name}-advertisers.csv`} columns={[{ key: "domain", label: "Advertiser" }, { key: "keywords", label: "Keywords", numeric: true }, { key: "ads", label: "Ads", numeric: true }, { key: "avg_pos", label: "Avg position", numeric: true, render: (r) => r.avg_pos.toFixed(1) }, { key: "top_share", label: "Top block share", numeric: true, render: (r) => (r.top_share * 100).toFixed(0) + "%" }]} /></Card>}
      {tab === "ads" && <Card><DataTable rows={allAds} rowKey={(r, i) => `${r.keyword}-${i}`} csvName={`${data.name}-ads.csv`} columns={[{ key: "keyword", label: "Keyword" }, { key: "block", label: "Block" }, { key: "position", label: "Pos", numeric: true }, { key: "domain", label: "Advertiser" }, { key: "title", label: "Headline", render: (r) => <a className="text-brand" href={r.url} target="_blank" rel="noreferrer">{r.title}</a> }, { key: "description", label: "Description", render: (r) => <span className="text-xs text-muted">{r.description}</span> }]} /></Card>}
      <div className="text-xs text-muted mt-2">{fmt(allAds.length)} ads across {fmt(data.items.length)} keywords.</div>
    </Page>
  );
}
