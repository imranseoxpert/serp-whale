"use client";
import { use } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { IntentBadge } from "@/components/KeywordTable";
import { KeywordActions } from "@/components/KeywordActions";
import { useState } from "react";

type Row = { keyword: string; intent: string | null; probability: number | null; secondary: string[] };

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data } = useReport<Row>(id, "row");
  const [sel, setSel] = useState<Set<string | number>>(new Set());
  if (!data) return <Spinner />;
  const selRows = data.items.filter((r) => sel.has(r.keyword));
  return (
    <Page title={data.name}>
      <ReportHeader r={data} />
      <Card>
        {selRows.length > 0 && <div className="mb-2"><KeywordActions keywords={selRows.map((r) => ({ keyword: r.keyword, intent: r.intent }))} /></div>}
        <DataTable rows={data.items} rowKey={(r) => r.keyword} selectable selected={sel} onSelect={setSel} csvName={`${data.name}.csv`} columns={[
          { key: "keyword", label: "Keyword" },
          { key: "intent", label: "Intent", render: (r) => <IntentBadge intent={r.intent} /> },
          { key: "probability", label: "Probability", numeric: true, render: (r) => r.probability == null ? "–" : (r.probability * 100).toFixed(0) + "%" },
          { key: "secondary", label: "Secondary", render: (r) => (r.secondary ?? []).map((s) => <IntentBadge key={s} intent={s} />), csv: (r) => (r.secondary ?? []).join(", ") },
        ]} />
      </Card>
    </Page>
  );
}
