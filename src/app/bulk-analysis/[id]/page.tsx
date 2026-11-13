"use client";
import { use } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, fmt } from "@/components/ui";
import { DataTable } from "@/components/DataTable";

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data } = useReport<Record<string, unknown>>(id, "row");
  if (!data) return <Spinner />;
  const c = data.config as Record<string, boolean>;
  return (
    <Page title={data.name}>
      <ReportHeader r={data} />
      <Card><DataTable rows={data.items} rowKey={(r) => String(r.target)} csvName={`${data.name}.csv`} columns={[
        { key: "target", label: "Target", render: (r) => <span className="font-medium text-xs break-all">{String(r.target)}</span> },
        ...(c.ranks ? [{ key: "rank", label: "Rank", numeric: true }] : []),
        ...(c.backlinks ? [{ key: "backlinks", label: "Backlinks", numeric: true, render: (r: Record<string, unknown>) => fmt(r.backlinks) }] : []),
        ...(c.referring_domains ? [{ key: "referring_domains", label: "Ref. domains", numeric: true, render: (r: Record<string, unknown>) => fmt(r.referring_domains) }] : []),
        ...(c.spam ? [{ key: "spam_score", label: "Spam", numeric: true }] : []),
        ...(c.new_lost ? [{ key: "new_backlinks", label: "New (30d)", numeric: true }, { key: "lost_backlinks", label: "Lost (30d)", numeric: true }] : []),
        ...(c.traffic ? [{ key: "traffic", label: "Organic traffic", numeric: true, render: (r: Record<string, unknown>) => fmt(r.traffic) }, { key: "keywords", label: "Keywords", numeric: true, render: (r: Record<string, unknown>) => fmt(r.keywords) }, { key: "paid_traffic", label: "Paid traffic", numeric: true, render: (r: Record<string, unknown>) => fmt(r.paid_traffic) }] : []),
      ]} /></Card>
    </Page>
  );
}
