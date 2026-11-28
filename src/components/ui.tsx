"use client";
import { useState, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";

export function Page({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="animate-in">
      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
          {desc && <p className="text-muted text-sm mt-1 max-w-3xl">{desc}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Card({ title, children, className = "", actions }: { title?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between mb-3">
          {title && <h2 className="font-semibold tracking-tight">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone, onClick, active }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "ok" | "warn" | "bad"; onClick?: () => void; active?: boolean }) {
  const color = tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "";
  const inner = (
    <>
      <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-brand/70 via-accent/40 to-transparent" />
      <div className="text-[11px] font-medium uppercase tracking-wider text-muted">{label}</div>
      <div className={`text-[26px] leading-tight font-semibold mt-1 tabular-nums tracking-tight ${color}`}>{value}</div>
      {sub && <div className="text-xs text-muted mt-0.5">{sub}</div>}
    </>
  );
  if (!onClick) return <div className="card py-3.5 relative overflow-hidden">{inner}</div>;
  return (
    <button type="button" onClick={onClick} className={`card py-3.5 relative overflow-hidden w-full text-left cursor-pointer transition-colors hover:border-brand ${active ? "!border-brand ring-2 ring-[var(--ring)]" : ""}`}>
      {inner}
    </button>
  );
}

export function Field({ label, children, hint, className = "" }: { label: string; children: ReactNode; hint?: string; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted mt-1">{hint}</span>}
    </label>
  );
}

export function Button({ children, loading, variant, size, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean; variant?: "primary" | "danger" | "default"; size?: "sm" }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} className={`btn ${variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-danger" : ""} ${size === "sm" ? "btn-sm" : ""} ${rest.className ?? ""}`}>
      {loading && <Loader2 size={14} className="animate-spin" />}
      {children}
    </button>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: "ok" | "warn" | "bad" | "brand" }) {
  return <span className={`badge ${tone ? `badge-${tone}` : ""}`}>{children}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center gap-2 text-muted text-sm py-6 justify-center"><Loader2 size={16} className="animate-spin" /> {label ?? "Loading…"}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="text-center text-muted text-sm py-10 border border-dashed border-line rounded-lg">{children}</div>;
}

export function ErrorBox({ error }: { error?: string | null }) {
  if (!error) return null;
  return <div className="rounded-md border border-red-200 bg-red-50 text-red-800 text-sm px-3 py-2 my-2 whitespace-pre-wrap">{error}</div>;
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: ReactNode }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex gap-1 border-b border-line mb-4 overflow-x-auto">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={`px-3 py-2 text-sm border-b-2 -mb-px whitespace-nowrap ${value === t.id ? "border-brand text-brand font-medium" : "border-transparent text-muted hover:text-ink"}`}>{t.label}</button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
      <div className={`card shadow-xl w-full ${wide ? "max-w-5xl" : "max-w-xl"} max-h-[90vh] overflow-auto`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold">{title}</h2>
          <button onClick={onClose} className="text-muted hover:text-ink"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-2 text-sm cursor-pointer select-none">
      <span onClick={() => onChange(!checked)} className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${checked ? "bg-brand" : "bg-gray-300"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
      </span>
      {label}
    </label>
  );
}

export function Pre({ children }: { children: ReactNode }) {
  return <pre className="mono whitespace-pre-wrap bg-gray-50 rounded p-2 border border-line max-h-72 overflow-auto">{children}</pre>;
}

export function Collapsible({ title, children, defaultOpen = false }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border border-line rounded-md">
      <button onClick={() => setOpen(!open)} className="w-full text-left px-3 py-2 text-sm font-medium flex justify-between">{title}<span className="text-muted">{open ? "−" : "+"}</span></button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </div>
  );
}

export function fmt(n: unknown, digits = 0): string {
  if (n === null || n === undefined || n === "" || Number.isNaN(Number(n))) return "–";
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: digits });
}
export function money(n: unknown, digits?: number): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "–";
  const v = Number(n);
  return "$" + v.toFixed(digits ?? (v < 1 ? 4 : 2));
}
export function pct(n: unknown, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "–";
  return (Number(n) * 100).toFixed(digits) + "%";
}
