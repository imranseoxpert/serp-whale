"use client";
import { useEffect, useState } from "react";
import { api, useApi } from "./api";

export type Loc = { location_code: number; location_name: string; location_type?: string; country_iso_code?: string };

export function LocationPicker({ value, onChange, countriesOnly, engine = "google" }: { value: Loc | null; onChange: (l: Loc) => void; countriesOnly?: boolean; engine?: string }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Loc[]>([]);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await api<Loc[]>(`/api/locations?q=${encodeURIComponent(q)}&engine=${engine}${countriesOnly ? "&countries=1" : ""}`);
        if (alive) setItems(r);
      } catch {}
    }, 150);
    return () => { alive = false; clearTimeout(t); };
  }, [q, countriesOnly, engine]);
  return (
    <div className="relative">
      <input className="input" placeholder="Search a country, city or postal code…" value={open ? q : value?.location_name ?? ""} onFocus={() => { setOpen(true); setQ(""); }} onChange={(e) => setQ(e.target.value)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && (
        <div className="absolute z-40 mt-1 w-full card p-1 max-h-64 overflow-auto shadow-lg">
          {items.length === 0 && <div className="text-xs text-muted p-2">No matches (locations load from DataForSEO once credentials are set)</div>}
          {items.map((l) => (
            <button key={l.location_code} className="block w-full text-left px-2 py-1 text-sm rounded hover:bg-gray-100" onMouseDown={() => { onChange(l); setOpen(false); }}>
              {l.location_name} <span className="text-muted text-xs">· {l.location_type} · {l.location_code}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function LanguageSelect({ value, onChange, engine = "google" }: { value: string; onChange: (code: string) => void; engine?: string }) {
  const { data } = useApi<{ language_code: string; language_name: string }[]>(`/api/languages?engine=${engine}`);
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {(data ?? [{ language_code: "en", language_name: "English" }]).map((l) => <option key={l.language_code} value={l.language_code}>{l.language_name}</option>)}
    </select>
  );
}

/** Convenience: location + language + device in a row, with defaults loaded from settings. */
export function useDefaults() {
  const { data } = useApi<{ location_code: number; location_name: string; language_code: string }>("/api/settings/defaults");
  return data;
}

export function LocLang({ loc, setLoc, lang, setLang, device, setDevice, countriesOnly }: { loc: Loc | null; setLoc: (l: Loc) => void; lang: string; setLang: (s: string) => void; device?: string; setDevice?: (d: string) => void; countriesOnly?: boolean }) {
  const d = useDefaults();
  useEffect(() => { if (d && !loc) { setLoc({ location_code: d.location_code, location_name: d.location_name }); setLang(d.language_code); } }, [d, loc, setLoc, setLang]);
  return (
    <>
      <label className="block"><span className="label">Location</span><LocationPicker value={loc} onChange={setLoc} countriesOnly={countriesOnly} /></label>
      <label className="block"><span className="label">Language</span><LanguageSelect value={lang} onChange={setLang} /></label>
      {setDevice && <label className="block"><span className="label">Device</span><select className="input" value={device} onChange={(e) => setDevice(e.target.value)}><option value="desktop">Desktop</option><option value="mobile">Mobile</option></select></label>}
    </>
  );
}
