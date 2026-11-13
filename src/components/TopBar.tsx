"use client";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ALL_TOOLS } from "@/lib/nav";
import { Search, AlertTriangle, Plus } from "lucide-react";
import type { Workspace } from "@/lib/workspace";

export function TopBar({ workspaces, current, dfsReady }: { workspaces: Workspace[]; current: number; dfsReady: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const [palette, setPalette] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); setQ(""); }
      if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key)) {
        const ws = workspaces[Number(e.key) - 1];
        if (ws) { e.preventDefault(); switchWs(ws.id); }
      }
      if (e.key === "Escape") setPalette(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces]);
  function switchWs(id: number) {
    document.cookie = `ws=${id}; path=/; max-age=31536000`;
    router.refresh();
  }
  async function addWs() {
    const name = prompt("Workspace name");
    if (!name) return;
    const r = await fetch("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    const j = await r.json();
    if (j.id) switchWs(j.id);
  }
  if (path?.startsWith("/share/")) return null;
  const results = ALL_TOOLS.filter((t) => !q || (t.label + " " + t.desc + " " + t.group).toLowerCase().includes(q.toLowerCase())).slice(0, 12);
  const cur = workspaces.find((w) => w.id === current);
  return (
    <header className="h-12 border-b border-line bg-panel flex items-center gap-3 px-4 sticky top-0 z-30">
      <div className="flex items-center gap-1">
        <select className="input !w-auto !py-1" value={current} onChange={(e) => switchWs(Number(e.target.value))} title="Workspace (⌘1–⌘9)">
          {workspaces.map((w, i) => <option key={w.id} value={w.id}>{w.name} {i < 9 ? `⌘${i + 1}` : ""}</option>)}
        </select>
        <button className="btn btn-sm" onClick={addWs} title="Add workspace"><Plus size={13} /></button>
        {cur?.logo && <img src={cur.logo} alt="" className="h-6 ml-1 rounded" />}
      </div>
      <button onClick={() => setPalette(true)} className="ml-auto btn btn-sm text-muted"><Search size={13} /> Jump to tool <kbd className="ml-1 rounded border px-1 text-[10px]">⌘K</kbd></button>
      {!dfsReady && <Link href="/settings" className="badge badge-warn flex items-center gap-1"><AlertTriangle size={12} /> DataForSEO not configured</Link>}
      {palette && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center pt-24" onClick={() => setPalette(false)}>
          <div className="w-[560px] card p-2 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <input autoFocus className="input" placeholder="Search tools…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && results[0]) { router.push(results[0].href); setPalette(false); } }} />
            <div className="mt-2 max-h-80 overflow-auto">
              {results.map((t) => (
                <Link key={t.href} href={t.href} onClick={() => setPalette(false)} className="block px-2 py-1.5 rounded hover:bg-gray-100">
                  <div className="font-medium">{t.label} <span className="text-muted text-xs">· {t.group}</span></div>
                  <div className="text-xs text-muted">{t.desc}</div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
