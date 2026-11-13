"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ReportsIndex } from "@/components/Reports";

export default function AiVisibility() {
  const router = useRouter();
  const [website, setWebsite] = useState(""); const [brand, setBrand] = useState(""); const [variants, setVariants] = useState(""); const [context, setContext] = useState(""); const [comps, setComps] = useState<string[]>([]); const [compInput, setCompInput] = useState("");
  const [worldwide, setWorldwide] = useState(false); const [loc, setLoc] = useState<Loc | null>(null); const [lang, setLang] = useState("en"); const [win, setWin] = useState(90); const [platforms, setPlatforms] = useState<string[]>(["google", "chat_gpt"]); const [excl, setExcl] = useState(true); const [topic, setTopic] = useState("");
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [suggested, setSuggested] = useState<string[]>([]); const [limit, setLimit] = useState(200);
  const suggest = async () => { setBusy(true); setErr(null); try { const r = await api<{ brand: string; competitors: string[] }>("/api/ai-visibility", { body: { action: "suggest", website, location_code: loc?.location_code, language_code: lang } }); if (r.brand && !brand) setBrand(r.brand); setSuggested(r.competitors); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const run = async () => { setBusy(true); setErr(null); try { const r = await api<{ id: number }>("/api/ai-visibility", { body: { name: `${brand} · ${worldwide ? "Worldwide" : loc?.location_name} · ${win}d`, brand: { name: brand, website: website || undefined, variants: variants.split(",").map((s) => s.trim()).filter(Boolean), context }, competitors: comps, location_code: worldwide ? null : loc?.location_code, location_name: worldwide ? "Worldwide" : loc?.location_name, language_code: lang, window_days: win, platforms, exclude_branded: excl, topic: topic || undefined, limit } }); router.push(`/ai-visibility/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  const nVariants = Math.min(2, variants.split(",").map((x) => x.trim()).filter(Boolean).length);
  const requests = platforms.length * (1 + nVariants + comps.length) + (website ? platforms.length : 0);
  const maxCost = requests * (0.1 + 0.001 * limit) + 0.01;
  return (
    <Page title="AI Visibility" desc="How often Google AI Overviews and ChatGPT name your brand versus up to five rivals, which prompts you win or lose, and which sites AI cites. Reads DataForSEO's database of already-collected AI answers — no prompt list needed, priced per request and per answer returned, cached per week.">
      <Card className="mb-4">
        <div className="grid md:grid-cols-4 gap-3">
          <Field label="Website (optional)"><div className="flex gap-1"><input className="input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="nike.com" /><Button size="sm" loading={busy} onClick={suggest} disabled={!website}>Suggest</Button></div></Field>
          <Field label="Brand name"><input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Nike" /></Field>
          <Field label="Other spellings (comma separated, up to 2)"><input className="input" value={variants} onChange={(e) => setVariants(e.target.value)} /></Field>
          <Field label="Context term (for ambiguous names)"><input className="input" value={context} onChange={(e) => setContext(e.target.value)} placeholder="e.g. shoes" /></Field>
          <Field label="Competitors (up to 5)" className="md:col-span-2"><div className="flex gap-1"><input className="input" value={compInput} onChange={(e) => setCompInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && compInput && comps.length < 5) { setComps([...comps, compInput.trim()]); setCompInput(""); } }} placeholder="Type a name and press Enter" /><Button size="sm" onClick={() => { if (compInput && comps.length < 5) { setComps([...comps, compInput.trim()]); setCompInput(""); } }}>Add</Button></div><div className="flex flex-wrap gap-1 mt-1">{comps.map((c) => <span key={c} className="badge badge-brand">{c} <button onClick={() => setComps(comps.filter((x) => x !== c))}>×</button></span>)}{suggested.filter((s) => !comps.includes(s)).map((s) => <button key={s} className="badge hover:bg-gray-200" onClick={() => comps.length < 5 && setComps([...comps, s])}>+ {s}</button>)}</div></Field>
          <div><Toggle checked={worldwide} onChange={setWorldwide} label="Worldwide (Google only)" />{!worldwide && <div className="mt-2 grid gap-2"><LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly /></div>}</div>
          <div><Field label="Answer window"><select className="input" value={win} onChange={(e) => setWin(Number(e.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={0}>All time</option></select></Field><Field label="Topic filter (optional)"><input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} /></Field><Field label="Answers fetched per brand" hint="DataForSEO charges $0.001 per answer returned, plus $0.10 per request"><select className="input" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{[100, 200, 500, 1000].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field></div>
          <div className="md:col-span-4 flex flex-wrap gap-4 items-center text-sm"><label className="inline-flex items-center gap-1"><input type="checkbox" checked={platforms.includes("google")} onChange={(e) => setPlatforms(e.target.checked ? [...platforms, "google"] : platforms.filter((p) => p !== "google"))} /> Google AI Overviews</label><label className="inline-flex items-center gap-1"><input type="checkbox" checked={platforms.includes("chat_gpt")} onChange={(e) => setPlatforms(e.target.checked ? [...platforms, "chat_gpt"] : platforms.filter((p) => p !== "chat_gpt"))} /> ChatGPT (US / English only)</label><Toggle checked={excl} onChange={setExcl} label="Exclude branded prompts" /></div>
        </div>
        <ErrorBox error={err} />
        <div className="mt-3 flex items-center gap-3"><Button variant="primary" loading={busy} disabled={!brand || !platforms.length} onClick={run}>Analyze</Button><span className="text-xs text-muted">{requests} requests · up to ${maxCost.toFixed(2)} (less when fewer answers match or results are cached for the week)</span></div>
      </Card>
      <ReportsIndex tool="ai-visibility" basePath="/ai-visibility" summaryCols={[{ label: "Share of voice", value: (r) => r.summary.share != null ? `${r.summary.share}% (#${r.summary.rank})` : "" }, { label: "Answers", value: (r) => String(r.summary.answers ?? "") }]} />
    </Page>
  );
}
