"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Card, Field, Button, ErrorBox } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { takeStashedKeywords } from "@/components/KeywordActions";

/** Generic "paste keywords + location/language + extras → POST → redirect to report" form. */
export function KeywordJobForm({ endpoint, basePath, stashKey, extra, extraValues, submitLabel, estimate, noLocation, countriesOnly, device }: { endpoint: string; basePath: string; stashKey?: string; extra?: ReactNode; extraValues?: Record<string, unknown>; submitLabel?: string; estimate?: (n: number) => string; noLocation?: boolean; countriesOnly?: boolean; device?: boolean }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [dev, setDev] = useState("desktop");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (stashKey) { const k = takeStashedKeywords(stashKey); if (k.length) setKeywords(k.join("\n")); } }, [stashKey]);
  const n = keywords.split(/\r?\n/).filter((l) => l.trim()).length;
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: number }>(endpoint, { body: { name, keywords, location_code: loc?.location_code, location_name: loc?.location_name, language_code: lang, device: dev, ...extraValues } });
      router.push(`${basePath}/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Card className="mb-4">
      <div className="grid md:grid-cols-3 gap-3">
        <Field label="Keywords (one per line)" className="md:row-span-3"><textarea className="input h-44 font-mono text-xs" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="keyword one&#10;keyword two" /><span className="text-xs text-muted">{n} keywords</span></Field>
        <Field label="Report name (optional)"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {!noLocation && <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly={countriesOnly} device={device ? dev : undefined} setDevice={device ? setDev : undefined} />}
        {extra}
      </div>
      <ErrorBox error={err} />
      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" loading={busy} disabled={!n} onClick={submit}>{submitLabel ?? "Run"}</Button>
        {estimate && n > 0 && <span className="text-xs text-muted">Estimated cost: {estimate(n)}</span>}
      </div>
    </Card>
  );
}
