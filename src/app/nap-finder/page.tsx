"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Collapsible } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ReportsIndex } from "@/components/Reports";
export default function Nap() {
  const router = useRouter(); const [f, setF] = useState({ business: "", address_line_1: "", address_line_2: "", city: "", state: "", postal_code: "", phones: "", exclude: "", method: "dfs" }); const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en"); const [device, setDevice] = useState("desktop"); const [terms, setTerms] = useState(""); const [lists, setLists] = useState<Record<string, string>>({}); const [listName, setListName] = useState("Default"); const [preview, setPreview] = useState<{ term: string }[] | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ defaultTerms: string[] }>("/api/nap-finder").then((r) => { let saved: Record<string, string> = {}; try { saved = JSON.parse(localStorage.getItem("nap-lists") ?? "{}"); } catch {} const all = { Default: r.defaultTerms.join("\n"), ...saved }; setLists(all); setTerms(all.Default); }); }, []);
  const body = () => ({ ...f, phones: f.phones.split(/\r?\n/), exclude: f.exclude.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), terms: terms.split(/\r?\n/).filter(Boolean), location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang, device });
  const run = async () => { setBusy(true); setErr(null); try { const r = await api<{ id: number }>("/api/nap-finder", { body: body() }); router.push(`/nap-finder/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  const saveList = () => { const name = prompt("List name", listName); if (!name) return; const n = { ...lists, [name]: terms }; setLists(n); setListName(name); const { Default, ...rest } = n; void Default; localStorage.setItem("nap-lists", JSON.stringify(rest)); };
  return <Page title="N.A.P Finder" desc="Searches Google for combinations of your business name, address and phone to find every citation — and the inconsistent or rogue ones. Placeholders: [business] [address_line_1] [address_line_2] [city] [state] [postal_code] [phone]. Wrap in quotes for exact match.">
    <Card className="mb-4">
      <div className="grid md:grid-cols-4 gap-3">
        <Field label="Business name"><input className="input" value={f.business} onChange={(e) => setF({ ...f, business: e.target.value })} /></Field><Field label="Address line 1"><input className="input" value={f.address_line_1} onChange={(e) => setF({ ...f, address_line_1: e.target.value })} /></Field><Field label="Address line 2 (optional)"><input className="input" value={f.address_line_2} onChange={(e) => setF({ ...f, address_line_2: e.target.value })} /></Field><Field label="City"><input className="input" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field><Field label="State / region"><input className="input" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} /></Field><Field label="Postal code"><input className="input" value={f.postal_code} onChange={(e) => setF({ ...f, postal_code: e.target.value })} /></Field>
        <Field label="Phone formats (one per line)"><textarea className="input h-20 text-xs" value={f.phones} onChange={(e) => setF({ ...f, phones: e.target.value })} placeholder={"(555) 123-4567\n555-123-4567\n+15551234567"} /></Field><Field label="Excluded domains (-site:)"><textarea className="input h-20 text-xs" value={f.exclude} onChange={(e) => setF({ ...f, exclude: e.target.value })} placeholder={"yelp.com\nfacebook.com"} /></Field>
        <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} device={device} setDevice={setDevice} />
        <Field label="Scrape SERP with"><select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="dfs">DataForSEO SERP API</option><option value="own_ip">My own IP</option><option value="proxies">Proxies</option></select></Field>
      </div>
      <Collapsible title={`Search term list: ${listName} (${terms.split(/\r?\n/).filter(Boolean).length} patterns)`}><div className="flex gap-2 mb-2 text-xs"><select className="input !w-auto !py-1" value={listName} onChange={(e) => { setListName(e.target.value); setTerms(lists[e.target.value]); }}>{Object.keys(lists).map((n) => <option key={n}>{n}</option>)}</select><Button size="sm" onClick={saveList}>Save as list</Button><Button size="sm" onClick={async () => { setPreview((await api<{ terms: { term: string }[] }>("/api/nap-finder", { body: { ...body(), preview: true } })).terms); }}>Preview expanded terms</Button></div><textarea className="input h-40 font-mono text-xs" value={terms} onChange={(e) => setTerms(e.target.value)} />{preview && <div className="text-xs mt-2 max-h-40 overflow-auto bg-gray-50 p-2 rounded">{preview.length} searches:<br />{preview.map((p) => <div key={p.term}>{p.term}</div>)}</div>}</Collapsible>
      <ErrorBox error={err} />
      <div className="mt-3"><Button variant="primary" loading={busy} onClick={run} disabled={!f.business}>Find citations</Button></div>
    </Card>
    <ReportsIndex tool="nap-finder" basePath="/nap-finder" summaryCols={[{ label: "Results", value: (r) => r.summary.results != null ? `${r.summary.results} on ${r.summary.domains} domains` : "" }]} />
  </Page>;
}
