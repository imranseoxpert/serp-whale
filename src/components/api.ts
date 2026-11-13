"use client";
import { useCallback, useEffect, useState } from "react";

export async function api<T = unknown>(url: string, opts?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(url, { method: opts?.method ?? (opts?.body ? "POST" : "GET"), headers: opts?.body ? { "content-type": "application/json" } : undefined, body: opts?.body ? JSON.stringify(opts.body) : undefined });
  const text = await r.text();
  let j: unknown;
  try { j = JSON.parse(text); } catch { throw new Error(text.slice(0, 300) || r.statusText); }
  if (!r.ok) throw new Error((j as { error?: string }).error ?? r.statusText);
  return j as T;
}

export function useApi<T = unknown>(url: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(url));
  const reload = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try { setData(await api<T>(url)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [url]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, [reload, ...deps]);
  return { data, error, loading, reload, setData };
}

/** Poll while predicate is true. */
export function usePoll<T = unknown>(url: string | null, active: (d: T | null) => boolean, intervalMs = 3000) {
  const r = useApi<T>(url);
  useEffect(() => {
    if (!url) return;
    if (!active(r.data)) return;
    const t = setInterval(() => r.reload(), intervalMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, r.data, intervalMs]);
  return r;
}

export function downloadCsv(filename: string, rows: Record<string, unknown>[], columns?: string[]) {
  if (!rows.length) return;
  const cols = columns ?? Array.from(rows.reduce((s, r) => { Object.keys(r).forEach((k) => s.add(k)); return s; }, new Set<string>()));
  const esc = (v: unknown) => { if (v === null || v === undefined) return ""; const s = typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
