"use client";
import Link from "next/link";
import { useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Button, Field, Modal, Empty, Spinner } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { Trash2 } from "lucide-react";

export default function SavedKeywords() {
  const { data, loading, reload } = useApi<{ id: number; name: string; count: number; location_name: string; language_code: string }[]>("/api/keyword-lists");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const create = async () => { await api("/api/keyword-lists", { body: { name, location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang } }); setOpen(false); setName(""); reload(); };
  return (
    <Page title="Saved Keywords" desc="Keyword lists per workspace. Save from any tool, tag, check metrics, map external data from CSV/Excel, export." actions={<Button variant="primary" onClick={() => setOpen(true)}>New list</Button>}>
      {loading && !data ? <Spinner /> : !data?.length ? <Empty>No lists yet. Create one, or select keywords in any tool and choose “Save to list”.</Empty> : (
        <Card>
          <table className="table">
            <thead><tr><th>List</th><th>Location</th><th>Language</th><th className="num">Keywords</th><th></th></tr></thead>
            <tbody>{data.map((l) => <tr key={l.id}><td><Link href={`/saved-keywords/${l.id}`} className="font-medium hover:underline">{l.name}</Link></td><td>{l.location_name}</td><td>{l.language_code}</td><td className="num">{l.count}</td><td><button className="text-muted hover:text-bad" onClick={async () => { if (confirm("Delete list and its keywords?")) { await api(`/api/keyword-lists?id=${l.id}`, { method: "DELETE" }); reload(); } }}><Trash2 size={14} /></button></td></tr>)}</tbody>
          </table>
        </Card>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="New keyword list">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3 mt-2"><LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} /></div>
        <div className="mt-3"><Button variant="primary" onClick={create} disabled={!name}>Create</Button></div>
      </Modal>
    </Page>
  );
}
