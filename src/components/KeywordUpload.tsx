"use client";
import { useEffect, useState } from "react";
import Papa from "papaparse";
import { Field } from "./ui";
import { takeStashedKeywords } from "./KeywordActions";

export type KwUp = { keyword: string; volume?: number | null; cpc?: number | null; intent?: string | null };

/** Paste or upload CSV/XLSX-exported CSV with column mapping; merges files, dedupes. */
export function KeywordUpload({ onChange, stashKey }: { onChange: (rows: KwUp[]) => void; stashKey?: string }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<{ name: string; rows: Record<string, string>[]; cols: string[] }[]>([]);
  const [map, setMap] = useState({ keyword: "", volume: "", cpc: "", intent: "" });
  useEffect(() => { if (stashKey) { const k = takeStashedKeywords(stashKey); if (k.length) setText(k.join("\n")); } }, [stashKey]);
  useEffect(() => {
    const out = new Map<string, KwUp>();
    for (const l of text.split(/\r?\n/)) { const k = l.trim().toLowerCase(); if (k) out.set(k, { keyword: k }); }
    for (const f of files) for (const r of f.rows) {
      const k = (r[map.keyword] ?? "").trim().toLowerCase();
      if (!k) continue;
      const n = (c: string) => (c && r[c] !== undefined && r[c] !== "" ? Number(String(r[c]).replace(/[^0-9.]/g, "")) : null);
      out.set(k, { keyword: k, volume: n(map.volume), cpc: n(map.cpc), intent: map.intent ? r[map.intent] || null : null });
    }
    onChange(Array.from(out.values()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, files, map]);
  const addFile = (f: File) => Papa.parse<Record<string, string>>(f, { header: true, skipEmptyLines: true, complete: (res) => {
    const cols = res.meta.fields ?? [];
    setFiles((fs) => [...fs, { name: f.name, rows: res.data, cols }]);
    if (!map.keyword) { const g = (names: string[]) => cols.find((c) => names.includes(c.toLowerCase())) ?? ""; setMap({ keyword: g(["keyword", "keywords", "query", "term"]), volume: g(["volume", "search volume", "search_volume", "sv"]), cpc: g(["cpc"]), intent: g(["intent", "search intent"]) }); }
  } });
  const cols = Array.from(new Set(files.flatMap((f) => f.cols)));
  return (
    <div className="grid md:grid-cols-2 gap-3">
      <Field label="Paste keywords (one per line)"><textarea className="input h-40 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div>
        <Field label="…or upload CSV files (merged, duplicates removed)"><input type="file" accept=".csv,text/csv" multiple onChange={(e) => Array.from(e.target.files ?? []).forEach(addFile)} /></Field>
        {files.length > 0 && <div className="text-xs text-muted mt-1">{files.map((f) => `${f.name} (${f.rows.length})`).join(", ")}</div>}
        {cols.length > 0 && <div className="grid grid-cols-2 gap-2 mt-2">{(["keyword", "volume", "cpc", "intent"] as const).map((k) => <Field key={k} label={k}><select className="input !py-1" value={map[k]} onChange={(e) => setMap({ ...map, [k]: e.target.value })}><option value="">—</option>{cols.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>)}</div>}
      </div>
    </div>
  );
}
