"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page } from "@/components/ui";
import { TrackerForm, type TrackerDraft } from "@/components/TrackerForm";

export default function NewTracker() {
  const router = useRouter();
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async (d: TrackerDraft) => { setBusy(true); setErr(null); try { const r = await api<{ id: number }>("/api/rank-tracker", { body: d }); const run = confirm("Tracker created. Run the first scan now?"); if (run) await api(`/api/rank-tracker/${r.id}/run`, { body: {} }); router.push(`/rank-tracker/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <Page title="New rank tracker"><TrackerForm onSubmit={submit} busy={busy} error={err} /></Page>;
}
