"use client";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Download, Search } from "lucide-react";
import { downloadCsv } from "./api";

export type Column<T> = { key: string; label: ReactNode; render?: (row: T, i: number) => ReactNode; numeric?: boolean; sortValue?: (row: T) => number | string | null | undefined; width?: string; csv?: (row: T) => unknown; hidden?: boolean };

export function DataTable<T extends Record<string, unknown>>({ rows, columns, rowKey, pageSize = 50, searchable = true, csvName, selectable, selected, onSelect, toolbar, emptyText, defaultSort, dense, maxHeight }: {
  rows: T[]; columns: Column<T>[]; rowKey?: (r: T, i: number) => string | number; pageSize?: number; searchable?: boolean; csvName?: string; selectable?: boolean; selected?: Set<string | number>; onSelect?: (s: Set<string | number>) => void; toolbar?: ReactNode; emptyText?: string; defaultSort?: { key: string; dir: "asc" | "desc" }; dense?: boolean; maxHeight?: string;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(defaultSort ?? null);
  const [page, setPage] = useState(0);
  const [ps, setPs] = useState(pageSize);
  const cols = columns.filter((c) => !c.hidden);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let out = needle ? rows.filter((r) => JSON.stringify(r).toLowerCase().includes(needle)) : rows.slice();
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      const val = (r: T) => (col?.sortValue ? col.sortValue(r) : (r[sort.key] as number | string | null | undefined));
      out = out.sort((a, b) => {
        const va = val(a), vb = val(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
        return sort.dir === "asc" ? c : -c;
      });
    }
    return out;
  }, [rows, q, sort, columns]);
  const pages = Math.max(1, Math.ceil(filtered.length / ps));
  const cur = Math.min(page, pages - 1);
  const slice = filtered.slice(cur * ps, cur * ps + ps);
  const keyOf = (r: T, i: number) => (rowKey ? rowKey(r, i) : (r.id as string | number) ?? i);
  const allSelected = selectable && slice.length > 0 && slice.every((r, i) => selected?.has(keyOf(r, i)));
  const toggleAll = () => { if (!onSelect) return; const s = new Set(selected); if (allSelected) slice.forEach((r, i) => s.delete(keyOf(r, i))); else slice.forEach((r, i) => s.add(keyOf(r, i))); onSelect(s); };
  const exportCsv = () => downloadCsv(csvName ?? "export.csv", filtered.map((r) => Object.fromEntries(columns.map((c) => [typeof c.label === "string" ? c.label : c.key, c.csv ? c.csv(r) : r[c.key]]))));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        {searchable && (
          <div className="relative">
            <Search size={13} className="absolute left-2 top-2.5 text-muted" />
            <input className="input !pl-7 !w-56" placeholder="Filter rows…" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </div>
        )}
        {toolbar}
        <div className="ml-auto flex items-center gap-2 text-xs text-muted">
          <span>{filtered.length.toLocaleString()} rows</span>
          <select className="input !w-auto !py-1 !text-xs" value={ps} onChange={(e) => { setPs(Number(e.target.value)); setPage(0); }}>{[25, 50, 100, 250, 500, 1000].map((n) => <option key={n} value={n}>{n}/page</option>)}</select>
          <button className="btn btn-sm" onClick={exportCsv} title="Export CSV"><Download size={12} /> CSV</button>
        </div>
      </div>
      <div className="overflow-auto border border-line rounded-md" style={{ maxHeight }}>
        <table className={`table ${dense ? "text-xs" : ""}`}>
          <thead>
            <tr>
              {selectable && <th className="w-6"><input type="checkbox" checked={!!allSelected} onChange={toggleAll} /></th>}
              {cols.map((c) => (
                <th key={c.key} style={{ width: c.width }} className={`${c.numeric ? "text-right" : ""} cursor-pointer select-none`} onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === "asc" ? "desc" : "asc" } : { key: c.key, dir: c.numeric ? "desc" : "asc" }))}>
                  <span className="inline-flex items-center gap-1">{c.label}{sort?.key === c.key && (sort.dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slice.length === 0 && <tr><td colSpan={cols.length + (selectable ? 1 : 0)} className="text-center text-muted py-8">{emptyText ?? "No rows"}</td></tr>}
            {slice.map((r, i) => {
              const k = keyOf(r, cur * ps + i);
              return (
                <tr key={String(k)}>
                  {selectable && <td><input type="checkbox" checked={selected?.has(k) ?? false} onChange={() => { if (!onSelect) return; const s = new Set(selected); if (s.has(k)) s.delete(k); else s.add(k); onSelect(s); }} /></td>}
                  {cols.map((c) => <td key={c.key} className={c.numeric ? "num" : ""}>{c.render ? c.render(r, cur * ps + i) : ((r[c.key] as ReactNode) ?? "–")}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-2 mt-2 text-xs">
          <button className="btn btn-sm" disabled={cur === 0} onClick={() => setPage(cur - 1)}>Prev</button>
          <span>Page {cur + 1} / {pages}</span>
          <button className="btn btn-sm" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}
