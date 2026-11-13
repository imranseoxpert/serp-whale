"use client";
import { use } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
type Row = { url: string; keyword: string; status: number; error: string | null; title: boolean; title_text: string; description: boolean; h1: boolean; h1_text: string; h2: boolean; h3plus: boolean; body: boolean; body_count: number; alt: boolean; url_slug: boolean; word_count: number; density: number };
const Y = ({ v }: { v: boolean }) => <span className={v ? "text-ok font-bold" : "text-bad"}>{v ? "✓" : "✗"}</span>;
export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params); const { data } = useReport<Row>(id, "row"); if (!data) return <Spinner />;
  return <Page title={data.name}><ReportHeader r={data} /><Card><DataTable rows={data.items} rowKey={(r) => r.url + r.keyword} csvName={`${data.name}.csv`} columns={[{ key: "url", label: "URL", render: (r) => <div><a className="text-brand text-xs break-all" href={r.url} target="_blank" rel="noreferrer">{r.url}</a>{r.error && <div className="text-bad text-xs">{r.error}</div>}</div> }, { key: "keyword", label: "Keyword", render: (r) => <span className="font-medium">{r.keyword}</span> }, { key: "title", label: "Title", render: (r) => <span title={r.title_text}><Y v={r.title} /></span>, csv: (r) => r.title }, { key: "description", label: "Meta desc", render: (r) => <Y v={r.description} /> }, { key: "h1", label: "H1", render: (r) => <span title={r.h1_text}><Y v={r.h1} /></span>, csv: (r) => r.h1 }, { key: "h2", label: "H2", render: (r) => <Y v={r.h2} /> }, { key: "h3plus", label: "H3+", render: (r) => <Y v={r.h3plus} /> }, { key: "body", label: "Body", render: (r) => <span><Y v={r.body} /> <span className="text-xs text-muted">×{r.body_count}</span></span>, csv: (r) => r.body_count }, { key: "alt", label: "Alt", render: (r) => <Y v={r.alt} /> }, { key: "url_slug", label: "URL", render: (r) => <Y v={r.url_slug} /> }, { key: "word_count", label: "Words", numeric: true }, { key: "density", label: "Density %", numeric: true }]} /></Card></Page>;
}
