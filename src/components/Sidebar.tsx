"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NAV } from "@/lib/nav";
import {
  Activity, Bot, ChevronDown, FileText, Gauge, Globe, Hammer, KeyRound, LineChart, MapPin, PanelLeftClose, PanelLeftOpen, ScanSearch, Search, Settings2, Swords, Zap,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  Overview: Gauge, "AI Search": Bot, Keywords: KeyRound, SERP: Search, Competitors: Swords, "Technical SEO": ScanSearch, "Rank Tracking": LineChart,
  "Search Console": Activity, Content: FileText, "Local SEO": MapPin, Indexing: Zap, Operations: Settings2,
};

const ALL = NAV.flatMap((g) => g.items);
function isActive(href: string, path: string | null) {
  if (!path) return false;
  if (href === path) return true;
  if (href === "/" || !path.startsWith(href + "/")) return false;
  // a more specific nav entry wins (e.g. /gsc/indexing over /gsc)
  return !ALL.some((o) => o.href !== href && o.href.startsWith(href + "/") && path.startsWith(o.href));
}

export function Sidebar() {
  const path = usePathname();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [rail, setRail] = useState(false);
  useEffect(() => {
    try {
      const s = localStorage.getItem("nav-open");
      if (s) setOpen(JSON.parse(s));
      setRail(localStorage.getItem("nav-rail") === "1");
    } catch {}
  }, []);
  const toggle = (g: string) =>
    setOpen((o) => {
      const n = { ...o, [g]: o[g] === false };
      try { localStorage.setItem("nav-open", JSON.stringify(n)); } catch {}
      return n;
    });
  const toggleRail = () =>
    setRail((r) => {
      try { localStorage.setItem("nav-rail", r ? "0" : "1"); } catch {}
      return !r;
    });
  if (path?.startsWith("/share/")) return null;

  if (rail) {
    return (
      <aside className="w-14 shrink-0 bg-side text-side-ink flex flex-col items-center sticky top-0 h-screen py-3 gap-1 border-r border-white/5">
        <Link href="/" className="mb-3 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-teal-400 to-teal-600 text-white shadow-lg shadow-teal-900/40" title="SERP Whale">
          <Hammer size={16} />
        </Link>
        {NAV.map((g) => {
          const Icon = ICONS[g.label] ?? Globe;
          const active = g.items.some((i) => isActive(i.href, path));
          return (
            <Link key={g.label} href={g.items[0].href} title={g.label} className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${active ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-white"}`}>
              <Icon size={17} />
            </Link>
          );
        })}
        <button onClick={toggleRail} className="mt-auto inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-white/5 hover:text-white" title="Expand sidebar">
          <PanelLeftOpen size={17} />
        </button>
      </aside>
    );
  }

  return (
    <aside className="w-64 shrink-0 bg-side text-side-ink flex flex-col sticky top-0 h-screen border-r border-white/5">
      <div className="flex items-center gap-2.5 px-4 h-14 border-b border-white/[0.06]">
        <Link href="/" className="flex items-center gap-2.5 text-white font-semibold text-[15px] tracking-tight">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-teal-400 to-teal-600 text-white shadow-lg shadow-teal-900/40">
            <Hammer size={16} />
          </span>
          SERP Whale
        </Link>
        <button onClick={toggleRail} className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-white/5 hover:text-white" title="Collapse sidebar">
          <PanelLeftClose size={15} />
        </button>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 py-3 text-[13px] space-y-0.5">
        {NAV.map((g) => {
          const Icon = ICONS[g.label] ?? Globe;
          const isOpen = open[g.label] !== false;
          const active = g.items.some((i) => isActive(i.href, path));
          return (
            <div key={g.label}>
              <button
                onClick={() => toggle(g.label)}
                className={`w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors ${active ? "text-teal-300" : "text-slate-500"} hover:text-slate-200`}
              >
                <Icon size={13} className="shrink-0" />
                <span className="flex-1 text-left">{g.label}</span>
                <ChevronDown size={12} className={`transition-transform ${isOpen ? "" : "-rotate-90"}`} />
              </button>
              {isOpen && (
                <div className="mb-2 mt-0.5 space-y-px">
                  {g.items.map((i) => {
                    const on = isActive(i.href, path);
                    return (
                      <Link
                        key={i.href}
                        href={i.href}
                        title={i.desc}
                        className={`relative flex items-center rounded-md pl-7 pr-2 py-[5px] transition-colors ${on ? "bg-white/[0.08] text-white font-medium" : "hover:bg-white/[0.04] hover:text-white"}`}
                      >
                        {on && <span className="absolute left-2.5 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-teal-400" />}
                        <span className="truncate">{i.label}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="px-4 py-3 text-[11px] text-slate-500 border-t border-white/[0.06] flex items-center gap-2">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400" />
        Local-first · data stays on this machine
      </div>
    </aside>
  );
}
