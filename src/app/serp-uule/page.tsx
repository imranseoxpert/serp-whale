"use client";
import { useEffect, useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { Star } from "lucide-react";

export default function Uule() {
  const [kw, setKw] = useState(""); const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en");
  const [res, setRes] = useState<{ url: string; uule: string; canonical: string } | null>(null); const [err, setErr] = useState<string | null>(null);
  const [favs, setFavs] = useState<Loc[]>([]);
  const [serp, setSerp] = useState<{ organic: { position: number; url: string; title: string; domain: string }[]; features: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { try { setFavs(JSON.parse(localStorage.getItem("uule-favs") ?? "[]")); } catch {} }, []);
  const saveFav = () => { if (!loc) return; const f = [...favs.filter((x) => x.location_code !== loc.location_code), loc]; setFavs(f); try { localStorage.setItem("uule-favs", JSON.stringify(f)); } catch {} };
  const run = async (open = true) => { setErr(null); try { const r = await api<{ url: string; uule: string; canonical: string }>("/api/serp-uule", { body: { keyword: kw, location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang } }); setRes(r); if (open) window.open(r.url, "_blank"); } catch (e) { setErr((e as Error).message); } };
  const live = async () => { setBusy(true); try { setSerp(await api("/api/serp", { body: { keyword: kw, location_code: loc?.location_code, language_code: lang, depth: 20 } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Page title="SERP UULE" desc="See Google results as a searcher in any city, region or postal code would. Builds the UULE parameter and opens Google in a new tab (free), or pulls the same SERP through DataForSEO.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-5 gap-3 items-end">
          <Field label="Search query"><input className="input" value={kw} onChange={(e) => setKw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} />
          <div className="flex gap-2"><Button variant="primary" onClick={() => run(true)} disabled={!kw || !loc}>Open in Google</Button><Button onClick={saveFav} disabled={!loc} title="Favorite this location"><Star size={14} /></Button><Button onClick={live} loading={busy} disabled={!kw || !loc}>DataForSEO SERP</Button></div>
        </div>
        {favs.length > 0 && <div className="mt-2 text-xs flex flex-wrap gap-1 items-center"><span className="text-muted">Favorites:</span>{favs.map((f) => <button key={f.location_code} className="badge hover:bg-gray-200" onClick={() => setLoc(f)}>{f.location_name}</button>)}</div>}
        <ErrorBox error={err} />
        {res && <div className="mt-3 text-xs"><div className="text-muted">Canonical name: {res.canonical}</div><div className="mono break-all">uule={res.uule}</div><a className="text-brand break-all" href={res.url} target="_blank" rel="noreferrer">{res.url}</a></div>}
      </Card>
      {serp && <Card title={`Live SERP · ${serp.features.filter((f) => f !== "organic").join(", ")}`}><ol className="text-sm">{serp.organic.map((o) => <li key={o.position} className="flex gap-2 py-1 border-b border-line"><span className="w-6 text-muted">{o.position}</span><div><a className="text-brand hover:underline" href={o.url} target="_blank" rel="noreferrer">{o.title}</a><div className="text-xs text-muted">{o.url}</div></div></li>)}</ol></Card>}
    </Page>
  );
}
