"use client";
import { use } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner } from "@/components/ui";
import { KeywordTable, type KwLike } from "@/components/KeywordTable";
import { api } from "@/components/api";

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, reload } = useReport<KwLike & { found: boolean }>(id, "row");
  if (!data) return <Spinner />;
  return (
    <Page title={data.name} desc={`${data.config.location_name} · ${data.config.language_code} · source ${data.config.source}`}>
      <ReportHeader r={data} onCancel={async () => { await api(`/api/reports/${id}`, { method: "PATCH", body: { cancel: true } }); reload(); }} />
      <Card><KeywordTable rows={data.items} csvName={`${data.name}.csv`} extraColumns={[{ key: "found", label: "Data", render: (r) => r.found ? <span className="badge badge-ok">yes</span> : <span className="badge">no data</span> }]} /></Card>
    </Page>
  );
}
