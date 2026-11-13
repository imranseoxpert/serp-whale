"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NAV } from "@/lib/nav";
import { ChevronDown, Hammer } from "lucide-react";

export function Sidebar() {
  const path = usePathname();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try { const s = localStorage.getItem("nav-open"); if (s) setOpen(JSON.parse(s)); } catch {}
  }, []);
  const toggle = (g: string) => setOpen((o) => { const n = { ...o, [g]: o[g] === false ? true : false }; try { localStorage.setItem("nav-open", JSON.stringify(n)); } catch {} return n; });
  if (path?.startsWith("/share/")) return null;
  return (
    <aside className="w-60 shrink-0 bg-side text-side-ink flex flex-col sticky top-0 h-screen overflow-y-auto">
      <Link href="/" className="flex items-center gap-2 px-4 py-4 text-white font-semibold text-base border-b border-white/10">
        <span className="inline-flex h-7 w-7 items-center justify-center rounded bg-brand text-white"><Hammer size={15} /></span>
        SEO Forge
      </Link>
      <nav className="flex-1 py-2 text-[13px]">
        {NAV.map((g) => {
          const isOpen = open[g.label] !== false;
          const active = g.items.some((i) => i.href === path || (i.href !== "/" && path?.startsWith(i.href + "/")));
          return (
            <div key={g.label} className="mb-1">
              <button onClick={() => toggle(g.label)} className={`w-full flex items-center justify-between px-4 py-1.5 text-[11px] uppercase tracking-wider ${active ? "text-teal-300" : "text-slate-400"} hover:text-white`}>
                {g.label}
                <ChevronDown size={12} className={`transition-transform ${isOpen ? "" : "-rotate-90"}`} />
              </button>
              {isOpen && g.items.map((i) => {
                const isActive = i.href === path || (i.href !== "/" && path?.startsWith(i.href + "/") && !NAV.flatMap((x) => x.items).some((o) => o.href !== i.href && o.href.startsWith(i.href + "/") && path?.startsWith(o.href)));
                return (
                  <Link key={i.href} href={i.href} className={`block px-4 py-1.5 pl-6 rounded-r-md transition-colors ${isActive ? "bg-white/10 text-white font-medium" : "hover:bg-white/5 hover:text-white"}`}>
                    {i.label}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="px-4 py-3 text-[11px] text-slate-500 border-t border-white/10">Local-first · data stays on this machine</div>
    </aside>
  );
}
