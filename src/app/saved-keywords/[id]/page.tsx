"use client";
import { use, useState } from "react";
import Papa from "papaparse";
import { api, useApi } from "@/components/api";
import { Page, Card, Button, Field, Modal, Spinner, ErrorBox, money } from "@/components/ui";
import { KeywordTable, type KwLike } from "@/components/KeywordTable";
import { METRIC_SOURCES } from "@/lib/shared/metrics";

type Resp = { list: { id: number; name: string; location_name: string; language_code: string }; keywords: (KwLike & { id: number })[] };

export default function ListPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, loading, reload } = useApi<Resp>(`/api/keyword-lists/${id}`);
  const [addOpen, setAddOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("");
  const [csvRows, setCsvRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const act = async (body: Record<string, unknown>, done?: (r: unknown) => void) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await api(`/api/keyword-lists/${id}`, { body }); done?.(r); reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const onFile = (f: File) => {
    Papa.parse<Record<string, string>>(f, { header: true, skipEmptyLines: true, complete: (res) => { setCsvRows(res.data); const cols = res.meta.fields ?? []; const guess = (names: string[]) => cols.find((c) => names.includes(c.toLowerCase())) ?? ""; setMapping({ keyword: guess(["keyword", "keywords", "query", "term"]), volume: guess(["volume", "search volume", "search_volume", "sv"]), cpc: guess(["cpc"]), kd: guess(["kd", "difficulty", "keyword difficulty"]), intent: guess(["intent", "search intent"]), tags: guess(["tags", "tag"]) }); } });
  };
  const doMap = () => {
    const rows = csvRows.map((r) => ({ keyword: r[mapping.keyword] ?? "", volume: mapping.volume && r[mapping.volume] !== "" ? Number(r[mapping.volume]) : null, cpc: mapping.cpc && r[mapping.cpc] !== "" ? Number(r[mapping.cpc]) : null, kd: mapping.kd && r[mapping.kd] !== "" ? Number(r[mapping.kd]) : null, intent: mapping.intent ? r[mapping.intent] || null : null, tags: mapping.tags && r[mapping.tags] ? r[mapping.tags].split(",").map((t) => t.trim()).filter(Boolean) : [] })).filter((r) => r.keyword);
    act({ action: "map", rows }, (r) => { setMsg(`Mapped ${(r as { mapped: number }).mapped} keywords.`); setMapOpen(false); });
  };
  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorBox error="List not found" />;
  return (
    <Page title={data.list.name} desc={`${data.list.location_name} · ${data.list.language_code} · ${data.keywords.length} keywords`} actions={<>
      <select className="input !w-auto" value={source} onChange={(e) => setSource(e.target.value)}><option value="">Default metrics source</option>{METRIC_SOURCES.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      <Button loading={busy} onClick={() => confirm(`Check metrics for all ${data.keywords.length} keywords? Keywords without volume are free; others cost roughly ${money(data.keywords.length * 0.0006, 3)}–${money(data.keywords.length * 0.011, 2)} depending on source.`) && act({ action: "metrics", source: source || undefined }, (r) => setMsg(`Updated ${(r as { updated: number }).updated} keywords, cost ${money((r as { cost: number }).cost, 4)}`))}>Check metrics</Button>
      <Button onClick={() => setMapOpen(true)}>Map keyword data</Button>
      <Button variant="primary" onClick={() => setAddOpen(true)}>Add keywords</Button>
    </>}>
      <ErrorBox error={err} />
      {msg && <div className="text-sm text-ok mb-2">{msg}</div>}
      <Card>
        <KeywordTable rows={data.keywords} rowKey={(r) => r.id} csvName={`${data.list.name}.csv`} extraActions={(sel) => (
          <>
            <Button size="sm" loading={busy} onClick={() => act({ action: "metrics", ids: sel.map((r) => r.id), source: source || undefined }, (r) => setMsg(`Updated ${(r as { updated: number }).updated}, cost ${money((r as { cost: number }).cost, 4)}`))}>Check metrics (selected)</Button>
            <Button size="sm" onClick={() => { const add = prompt("Tags to add (comma separated)") ?? ""; const remove = prompt("Tags to remove (comma separated)") ?? ""; act({ action: "tags", ids: sel.map((r) => r.id), add: add.split(",").map((s) => s.trim()).filter(Boolean), remove: remove.split(",").map((s) => s.trim()).filter(Boolean) }); }}>Update tags</Button>
            <Button size="sm" variant="danger" onClick={() => confirm(`Remove ${sel.length} keywords?`) && act({ action: "remove", ids: sel.map((r) => r.id) })}>Remove</Button>
          </>
        )} />
      </Card>
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add keywords (one per line)">
        <textarea className="input h-60" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="mt-3"><Button variant="primary" loading={busy} onClick={() => act({ action: "add", keywords: text.split(/\r?\n/).map((k) => ({ keyword: k.trim() })).filter((k) => k.keyword) }, (r) => { setMsg(`Added ${(r as { added: number }).added}, skipped ${(r as { skipped: number }).skipped} duplicates.`); setAddOpen(false); setText(""); })}>Add</Button></div>
      </Modal>
      <Modal open={mapOpen} onClose={() => setMapOpen(false)} title="Map keyword data from CSV / Excel-exported CSV">
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        {csvRows.length > 0 && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {["keyword", "volume", "cpc", "kd", "intent", "tags"].map((f) => <Field key={f} label={f}><select className="input" value={mapping[f] ?? ""} onChange={(e) => setMapping({ ...mapping, [f]: e.target.value })}><option value="">—</option>{Object.keys(csvRows[0]).map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>)}
            <div className="col-span-2 text-xs text-muted">{csvRows.length} rows. Matching is case-insensitive; external values override existing ones. Unknown keywords are added.</div>
            <div className="col-span-2"><Button variant="primary" loading={busy} disabled={!mapping.keyword} onClick={doMap}>Import data</Button></div>
          </div>
        )}
      </Modal>
    </Page>
  );
}
