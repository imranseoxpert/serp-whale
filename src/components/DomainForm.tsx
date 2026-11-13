"use client";
import { useState, type ReactNode } from "react";
import { Card, Field, Button, ErrorBox } from "./ui";
import { LocLang, type Loc } from "./pickers";

export function DomainForm({ onSubmit, busy, error, extra, label = "Domain or URL", withLocation = true, submitLabel = "Analyze", placeholder = "example.com" }: { onSubmit: (v: { target: string; loc: Loc | null; lang: string }) => void; busy?: boolean; error?: string | null; extra?: ReactNode; label?: string; withLocation?: boolean; submitLabel?: string; placeholder?: string }) {
  const [target, setTarget] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  return (
    <Card className="mb-4">
      <div className="grid md:grid-cols-5 gap-3 items-end">
        <Field label={label} className="md:col-span-2"><input className="input" value={target} onChange={(e) => setTarget(e.target.value)} placeholder={placeholder} onKeyDown={(e) => e.key === "Enter" && onSubmit({ target, loc, lang })} /></Field>
        {withLocation && <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly />}
        {extra}
        <Button variant="primary" loading={busy} disabled={!target} onClick={() => onSubmit({ target, loc, lang })}>{submitLabel}</Button>
      </div>
      <ErrorBox error={error} />
    </Card>
  );
}
