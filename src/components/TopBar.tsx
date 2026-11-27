"use client";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ALL_TOOLS } from "@/lib/nav";
import { AlertTriangle, ChevronRight, CornerDownLeft, Monitor, Moon, Plus, Search, Sun } from "lucide-react";
import type { Workspace } from "@/lib/workspace";

type Theme = "light" | "dark" | "system";

function applyTheme(t: Theme) {
  const dark = t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function TopBar({ workspaces, current, dfsReady }: { workspaces: Workspace[]; current: number; dfsReady: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const [palette, setPalette] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    let t: Theme = "system";
    try { t = (localStorage.getItem("theme") as Theme) || "system"; } catch {}
    setTheme(t);
    applyTheme(t);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => { try { if ((localStorage.getItem("theme") || "system") === "system") applyTheme("system"); } catch {} };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  function cycleTheme() {
    const next: Theme = theme === "light" ? "dark" : theme === "dark" ? "system" : "light";
    setTheme(next);
    try { localStorage.setItem("theme", next); } catch {}
    applyTheme(next);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); setQ(""); setSel(0); }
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

  const results = useMemo(
    () => ALL_TOOLS.filter((t) => !q || (t.label + " " + t.desc + " " + t.group).toLowerCase().includes(q.toLowerCase())).slice(0, 12),
    [q],
  );
  const crumb = useMemo(() => {
    const exact = ALL_TOOLS.find((t) => t.href === path);
    return exact ?? ALL_TOOLS.filter((t) => t.href !== "/" && path?.startsWith(t.href + "/")).sort((a, b) => b.href.length - a.href.length)[0];
  }, [path]);
  if (path?.startsWith("/share/")) return null;
  const cur = workspaces.find((w) => w.id === current);
  const go = (href: string) => { router.push(href); setPalette(false); };
  const ThemeIcon = theme === "light" ? Sun : theme === "dark" ? Moon : Monitor;

  return (
    <header className="h-14 border-b border-line bg-panel/80 backdrop-blur-md flex items-center gap-3 px-5 sticky top-0 z-30">
      <div className="flex items-center gap-1.5">
        {cur?.logo && <img src={cur.logo} alt="" className="h-6 w-6 rounded-md object-cover" />}
        <select className="input !w-auto !py-1 !pr-8 font-medium" value={current} onChange={(e) => switchWs(Number(e.target.value))} title="Workspace (⌘1–⌘9)">
          {workspaces.map((w, i) => <option key={w.id} value={w.id}>{w.name}{i < 9 ? `  ⌘${i + 1}` : ""}</option>)}
        </select>
        <button className="btn btn-sm !px-1.5" onClick={addWs} title="Add workspace"><Plus size={14} /></button>
      </div>
      {crumb && (
        <nav className="hidden md:flex items-center gap-1 text-[13px] text-muted min-w-0">
          <ChevronRight size={14} className="opacity-50" />
          <span>{crumb.group}</span>
          <ChevronRight size={14} className="opacity-50" />
          <Link href={crumb.href} className="text-ink font-medium truncate hover:text-brand-ink">{crumb.label}</Link>
        </nav>
      )}
      <div className="ml-auto flex items-center gap-2">
        {!dfsReady && (
          <Link href="/settings" className="badge badge-warn !py-1"><AlertTriangle size={12} /> DataForSEO not configured</Link>
        )}
        <button onClick={() => { setPalette(true); setQ(""); setSel(0); }} className="flex items-center gap-2 rounded-lg border border-line bg-panel-2 pl-2.5 pr-1.5 py-1 text-[13px] text-muted hover:border-line-strong w-56 transition-colors">
          <Search size={14} />
          <span className="flex-1 text-left">Search tools…</span>
          <kbd className="kbd">⌘K</kbd>
        </button>
        <button onClick={cycleTheme} className="btn btn-sm !px-1.5 !py-1.5" title={`Theme: ${theme}`}><ThemeIcon size={15} /></button>
      </div>
      {palette && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-start justify-center pt-[14vh]" onClick={() => setPalette(false)}>
          <div className="animate-in w-[600px] max-w-[92vw] rounded-2xl border border-line bg-panel shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-4 border-b border-line">
              <Search size={16} className="text-muted" />
              <input
                autoFocus
                className="flex-1 bg-transparent py-3.5 text-[15px] outline-none placeholder:text-muted"
                placeholder="Jump to a tool…"
                value={q}
                onChange={(e) => { setQ(e.target.value); setSel(0); }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(results.length - 1, s + 1)); }
                  if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
                  if (e.key === "Enter" && results[sel]) go(results[sel].href);
                }}
              />
              <kbd className="kbd">esc</kbd>
            </div>
            <div className="max-h-[52vh] overflow-auto p-1.5">
              {results.length === 0 && <div className="px-3 py-6 text-center text-muted text-sm">No tools match “{q}”.</div>}
              {results.map((t, i) => (
                <button
                  key={t.href}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => go(t.href)}
                  className={`w-full text-left flex items-center gap-3 px-3 py-2 rounded-lg ${i === sel ? "bg-brand-soft" : ""}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{t.label} <span className="text-muted text-xs font-normal">· {t.group}</span></div>
                    <div className="text-xs text-muted truncate">{t.desc}</div>
                  </div>
                  {i === sel && <CornerDownLeft size={14} className="text-muted shrink-0" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
