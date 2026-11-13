"use client";
import { useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Empty, Badge } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { useProperties, GscPicker } from "@/components/GscPicker";
export default function AutoIndexing() {
  const props = useProperties(); const [pid, setPid] = useState<number | null>(null); const [urls, setUrls] = useState(""); const [removal, setRemoval] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [res, setRes] = useState<{ url: string; status: string; response: string }[] | null>(null);
  const log = useApi<{ id: number; url: string; type: string; status: string; response: string; created_at: string }[]>("/api/indexing-log?provider=google");
  const submit = async () => { if (!pid) return; setBusy(true); setErr(null); try { setRes(await api(`/api/gsc/${pid}`, { body: { action: "index", urls: urls.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), type: removal ? "URL_" + "DELETED" : "URL_UPDATED" } })); log.reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <Page title="Auto Indexing (Google Indexing API)" desc="Submit URLs for (re)indexing through the Google Indexing API using your own service account (the account must be an Owner of the property). Google's default quota is 200 URLs per day per project." actions={props.data?.length ? <GscPicker value={pid} onChange={setPid} props={props.data} /> : null}>
    {!props.data?.length ? <Empty>Connect a Search Console property first.</Empty> : <>
      <Card className="mb-4"><div className="grid md:grid-cols-4 gap-3"><Field label="URLs (one per line)" className="md:col-span-3"><textarea className="input h-32 font-mono text-xs" value={urls} onChange={(e) => setUrls(e.target.value)} /></Field><div><Field label="Notification type"><select className="input" value={removal ? "removed" : "updated"} onChange={(e) => setRemoval(e.target.value === "removed")}><option value="updated">URL updated / new</option><option value="removed">URL removed</option></select></Field><Button variant="primary" className="mt-2" loading={busy} onClick={submit} disabled={!urls.trim()}>Submit</Button></div></div><ErrorBox error={err} />{res && <div className="mt-2 text-xs">{res.map((r) => <div key={r.url}><Badge tone={r.status === "ok" ? "ok" : "bad"}>{r.status}</Badge> {r.url} <span className="text-muted">{r.response}</span></div>)}</div>}</Card>
      <Card title="Submission history"><DataTable rows={log.data ?? []} rowKey={(r) => r.id} columns={[{ key: "created_at", label: "When" }, { key: "url", label: "URL", render: (r) => <span className="text-xs break-all">{r.url}</span> }, { key: "type", label: "Type" }, { key: "status", label: "Status", render: (r) => <Badge tone={r.status === "ok" ? "ok" : "bad"}>{r.status}</Badge> }, { key: "response", label: "Response", render: (r) => <span className="text-xs text-muted">{r.response}</span> }]} /></Card>
    </>}
  </Page>;
}
