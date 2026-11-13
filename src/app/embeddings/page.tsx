"use client";
import { useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Stat, fmt, Empty } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
export default function Embeddings() {
  const { data, reload } = useApi<{ namespaces: { namespace: string; model: string; count: number; updated: string }[]; total: number }>("/api/embeddings");
  const [ns, setNs] = useState("content"); const [texts, setTexts] = useState(""); const [q, setQ] = useState(""); const [qns, setQns] = useState(""); const [res, setRes] = useState<{ text: string; namespace: string; similarity: number }[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const add = async () => { setBusy(true); setErr(null); try { await api("/api/embeddings", { body: { namespace: ns, texts: texts.split(/\r?\n/) } }); setTexts(""); reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const search = async () => { setBusy(true); setErr(null); try { setRes(await api(`/api/embeddings?q=${encodeURIComponent(q)}${qns ? `&namespace=${qns}` : ""}`)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <Page title="Embedding Database" desc="Semantic vectors for keywords, queries, headings or URLs — stored locally and reused by Semantic Clustering, Topic Clusters and Internal Links. Search by meaning across everything you have embedded. Uses OpenAI or a local Ollama model.">
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat label="Vectors stored" value={fmt(data?.total)} /><Stat label="Namespaces" value={data?.namespaces.length ?? 0} /></div>
    <div className="grid lg:grid-cols-2 gap-4">
      <Card title="Add texts"><Field label="Namespace"><input className="input" value={ns} onChange={(e) => setNs(e.target.value)} placeholder="content · urls · headings" /></Field><Field label="Texts (one per line)"><textarea className="input h-40 text-xs" value={texts} onChange={(e) => setTexts(e.target.value)} /></Field><Button variant="primary" loading={busy} onClick={add} disabled={!texts.trim()}>Embed</Button></Card>
      <Card title="Semantic search"><div className="flex gap-2"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. how to fix slow wordpress" onKeyDown={(e) => e.key === "Enter" && search()} /><select className="input !w-auto" value={qns} onChange={(e) => setQns(e.target.value)}><option value="">all</option>{data?.namespaces.map((n) => <option key={n.namespace + n.model} value={n.namespace}>{n.namespace}</option>)}</select><Button loading={busy} onClick={search}>Search</Button></div>{res && <DataTable rows={res} rowKey={(r, i) => i} searchable={false} columns={[{ key: "text", label: "Text" }, { key: "namespace", label: "Namespace" }, { key: "similarity", label: "Similarity", numeric: true }]} />}</Card>
    </div>
    <ErrorBox error={err} />
    <Card title="Namespaces" className="mt-4">{!data?.namespaces.length ? <Empty>Nothing embedded yet. Keyword clustering and topic clusters add to the “keywords” namespace automatically.</Empty> : <DataTable rows={data.namespaces} rowKey={(r) => r.namespace + r.model} searchable={false} columns={[{ key: "namespace", label: "Namespace" }, { key: "model", label: "Model" }, { key: "count", label: "Vectors", numeric: true }, { key: "updated", label: "Updated" }, { key: "x", label: "", render: (r) => <button className="text-xs text-bad" onClick={async () => { if (confirm(`Delete namespace ${r.namespace}?`)) { await api(`/api/embeddings?namespace=${r.namespace}`, { method: "DELETE" }); reload(); } }}>delete</button> }]} />}</Card>
  </Page>;
}
