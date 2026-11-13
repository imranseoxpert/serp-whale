"use client";
import { use, useState } from "react";
import { useReport, ReportHeader } from "@/components/Reports";
import { Page, Card, Spinner, Button, fmt } from "@/components/ui";
import { KeywordTable, type KwLike } from "@/components/KeywordTable";
import { api } from "@/components/api";

export default function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, reload } = useReport<KwLike & { seed: string; seed_type: string; amazon_volume?: number | null }>(id, "row");
  const [busy, setBusy] = useState(false);
  const [seed, setSeed] = useState("");
  if (!data) return <Spinner />;
  const seeds = Array.from(new Set(data.items.map((i) => i.seed)));
  const rows = seed ? data.items.filter((i) => i.seed === seed) : data.items;
  const act = async (action: string) => { if (!confirm(`Check ${action === "metrics" ? "Google metrics" : "Amazon volume"} for ${data.items.length} suggestions via DataForSEO?`)) return; setBusy(true); try { await api(`/api/autocomplete/${id}`, { body: { action } }); reload(); } finally { setBusy(false); } };
  const isAmazon = data.config.engine === "amazon";
  return (
    <Page title={data.name} desc={`${data.config.engine} · ${String(data.config.engine === "amazon" ? data.config.amazon_store : data.config.location_name ?? "United States")} · ${fmt(data.summary.lookups)} lookups · ${fmt(data.summary.failures)} empty · ${fmt(data.summary.excluded)} excluded`} actions={<><Button loading={busy} onClick={() => act("metrics")}>Check metrics</Button>{isAmazon && <Button loading={busy} onClick={() => act("amazon_volume")}>Check Amazon volume</Button>}</>}>
      <ReportHeader r={data} />
      <Card>
        <KeywordTable rows={rows} csvName={`${data.name}.csv`} toolbar={<select className="input !w-auto !py-1 !text-xs" value={seed} onChange={(e) => setSeed(e.target.value)}><option value="">All seeds</option>{seeds.map((s) => <option key={s} value={s}>{s}</option>)}</select>} extraColumns={[...(isAmazon ? [{ key: "amazon_volume", label: "Amazon vol.", numeric: true, render: (r: KwLike & { amazon_volume?: number | null }) => fmt(r.amazon_volume) }] : []), { key: "word_count", label: "Words", numeric: true }, { key: "seed", label: "Found from", render: (r) => <span className="text-xs">{r.seed} <span className="badge">{r.seed_type}</span></span> }]} />
      </Card>
    </Page>
  );
}
