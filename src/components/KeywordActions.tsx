"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, useApi } from "./api";
import { Button, Modal, Field } from "./ui";
import { Bookmark, Send } from "lucide-react";
import type { KwInput } from "@/lib/tools/keyword-lists";

export function stashKeywords(target: string, keywords: string[]) {
  try { sessionStorage.setItem("handoff:" + target, JSON.stringify(keywords)); } catch {}
}
export function takeStashedKeywords(target: string): string[] {
  try { const v = sessionStorage.getItem("handoff:" + target); if (v) { sessionStorage.removeItem("handoff:" + target); return JSON.parse(v); } } catch {}
  return [];
}

export function KeywordActions({ keywords, label }: { keywords: KwInput[]; label?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const lists = useApi<{ id: number; name: string; count: number }[]>(open ? "/api/keyword-lists" : null, [open]);
  const [listId, setListId] = useState<string>("");
  const [newName, setNewName] = useState("");
  const kws = keywords.map((k) => k.keyword);
  const save = async () => {
    setBusy(true); setMsg("");
    try {
      let id = Number(listId);
      if (!id) { const r = await api<{ id: number }>("/api/keyword-lists", { body: { name: newName || "New list" } }); id = r.id; }
      const r = await api<{ added: number; skipped: number }>(`/api/keyword-lists/${id}`, { body: { action: "add", keywords } });
      setMsg(`Added ${r.added}, skipped ${r.skipped} duplicates.`);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  if (!keywords.length) return null;
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted">{label ?? `${keywords.length} selected`}</span>
        <Button size="sm" onClick={() => setOpen(true)}><Bookmark size={12} /> Save to list</Button>
        <Button size="sm" onClick={() => { stashKeywords("rank-tracker", kws); router.push("/rank-tracker/new"); }}><Send size={12} /> Rank Tracker</Button>
        <Button size="sm" onClick={() => { stashKeywords("serp-clustering", kws); router.push("/serp-clustering"); }}><Send size={12} /> SERP Clustering</Button>
        <Button size="sm" onClick={() => { stashKeywords("semantic-clustering", kws); router.push("/semantic-clustering"); }}><Send size={12} /> Semantic Clustering</Button>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title={`Save ${keywords.length} keyword(s) to a list`}>
        <Field label="Existing list"><select className="input" value={listId} onChange={(e) => setListId(e.target.value)}><option value="">— create new —</option>{(lists.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}</select></Field>
        {!listId && <Field label="New list name"><input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>}
        <div className="flex items-center gap-2 mt-3"><Button variant="primary" loading={busy} onClick={save}>Add keywords</Button><span className="text-sm text-muted">{msg}</span></div>
      </Modal>
    </>
  );
}
