"use client";
import { use, useState } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Tabs } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { KeywordActions } from "@/components/KeywordActions";

type Row = { keyword: string; question: string; level: number; url: string | null; domain: string | null; title: string | null; order: number };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data } = useReport<Row>(id, "row");
  const [tab, setTab] = useState("table");
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  if (!data) return <Spinner />;
  const byKw = new Map<string, Row[]>();
  for (const r of data.items) byKw.set(r.keyword, [...(byKw.get(r.keyword) ?? []), r]);
  const domains = new Map<string, number>();
  for (const r of data.items) if (r.domain) domains.set(r.domain, (domains.get(r.domain) ?? 0) + 1);
  const selRows = data.items.filter((r) => sel.has(r.question));
  return (
    <Page title={data.name}>
      <ReportHeader r={data} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "table", label: "Questions" }, { id: "tree", label: "Tree view" }, { id: "domains", label: "Cited domains" }]} />
      {tab === "table" && <Card>{selRows.length > 0 && <div className="mb-2"><KeywordActions keywords={selRows.map((r) => ({ keyword: r.question }))} /></div>}<DataTable rows={data.items} rowKey={(r) => r.question} selectable selected={sel} onSelect={setSel} csvName={`${data.name}.csv`} columns={[{ key: "keyword", label: "Keyword" }, { key: "question", label: "Question", render: (r) => <span className="font-medium">{r.question}</span> }, { key: "level", label: "Layer", numeric: true }, { key: "url", label: "Answer source", render: (r) => r.url ? <a className="text-brand hover:underline text-xs" href={r.url} target="_blank" rel="noreferrer">{r.title || r.url}</a> : <span className="badge" title="Google answered this question with an AI overview; no source page is returned">AI answer</span> }, { key: "domain", label: "Domain" }]} /></Card>}
      {tab === "tree" && <div className="grid md:grid-cols-2 gap-3">{Array.from(byKw).map(([kw, rows]) => <Card key={kw} title={kw}><ul className="text-sm">{rows.map((r) => <li key={r.question} style={{ paddingLeft: (r.level - 1) * 16 }} className="py-0.5 border-l border-line pl-2">{r.question}{r.domain && <span className="text-muted text-xs ml-1">· {r.domain}</span>}</li>)}</ul></Card>)}</div>}
      {tab === "domains" && <Card><DataTable rows={Array.from(domains).map(([domain, count]) => ({ domain, count }))} columns={[{ key: "domain", label: "Domain" }, { key: "count", label: "Answers cited", numeric: true }]} defaultSort={{ key: "count", dir: "desc" }} /></Card>}
    </Page>
  );
}
