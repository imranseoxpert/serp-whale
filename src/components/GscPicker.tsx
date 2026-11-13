"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, useApi } from "./api";
import { Button, Field, Modal, Spinner, Empty } from "./ui";

export type Prop = { id: number; site_url: string; service_account_id: number; last_sync: string | null; rows: number; first_date: string | null; last_date: string | null };

export function useProperties() { return useApi<Prop[]>("/api/gsc/properties"); }

export function GscPicker({ value, onChange, props }: { value: number | null; onChange: (id: number) => void; props: Prop[] }) {
  useEffect(() => { if (!value && props.length) { let saved = 0; try { saved = Number(localStorage.getItem("gsc-prop")); } catch {} onChange(props.some((p) => p.id === saved) ? saved : props[0].id); } }, [props, value, onChange]);
  return <select className="input !w-auto" value={value ?? ""} onChange={(e) => { onChange(Number(e.target.value)); try { localStorage.setItem("gsc-prop", e.target.value); } catch {} }}>{props.map((p) => <option key={p.id} value={p.id}>{p.site_url}</option>)}</select>;
}

export function DateRange({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const preset = (d: number) => { const t = new Date(); t.setUTCDate(t.getUTCDate() - 2); const f = new Date(t); f.setUTCDate(f.getUTCDate() - d + 1); setFrom(f.toISOString().slice(0, 10)); setTo(t.toISOString().slice(0, 10)); };
  return <div className="flex items-center gap-1 text-xs"><input type="date" className="input !w-auto !py-1" value={from} onChange={(e) => setFrom(e.target.value)} /><span>→</span><input type="date" className="input !w-auto !py-1" value={to} onChange={(e) => setTo(e.target.value)} />{[28, 90, 180, 365, 480].map((d) => <button key={d} className="btn btn-sm" onClick={() => preset(d)}>{d >= 365 ? `${Math.round(d / 30)}mo` : `${d}d`}</button>)}</div>;
}

export function daysAgo(n: number) { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }

export function GscConnect({ onDone }: { onDone: () => void }) {
  const sa = useApi<{ id: number; name: string; client_email: string }[]>("/api/service-accounts");
  const [open, setOpen] = useState(false); const [saId, setSaId] = useState<number | null>(null); const [sites, setSites] = useState<{ siteUrl: string; permissionLevel: string }[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const load = async (id: number) => { setSaId(id); setBusy(true); setErr(null); try { setSites(await api(`/api/gsc/properties?sites_for=${id}`)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <>
    <Button variant="primary" onClick={() => setOpen(true)}>Connect property</Button>
    <Modal open={open} onClose={() => setOpen(false)} title="Connect a Search Console property">
      {!sa.data?.length ? <div className="text-sm">Add a Google service account JSON key in <Link className="underline" href="/settings">Settings → Google</Link>, then add its email as a user (Full or Owner) in Search Console.</div> : <>
        <Field label="Service account"><select className="input" value={saId ?? ""} onChange={(e) => load(Number(e.target.value))}><option value="">— choose —</option>{sa.data.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.client_email})</option>)}</select></Field>
        {busy && <Spinner />}{err && <div className="text-bad text-sm">{err}</div>}
        {sites && (sites.length === 0 ? <Empty>No sites visible to this service account</Empty> : <ul className="divide-y divide-line text-sm mt-2">{sites.map((s) => <li key={s.siteUrl} className="py-1.5 flex items-center"><span>{s.siteUrl} <span className="badge ml-1">{s.permissionLevel}</span></span><Button size="sm" className="ml-auto" onClick={async () => { await api("/api/gsc/properties", { body: { site_url: s.siteUrl, service_account_id: saId } }); setOpen(false); onDone(); }}>Add & sync 16 months</Button></li>)}</ul>)}
      </>}
    </Modal>
  </>;
}
