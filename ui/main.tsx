/// <reference types="vite/client" />
// SPA entry (ADR-002): file-based routes from src/app/**/page.tsx, the root layout from src/app/layout.tsx
// rebuilt on the client, and Next-style `params` promises for pages that call `use(params)`.
import "../src/app/globals.css";
import { Component, StrictMode, Suspense, lazy, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation, useParams } from "react-router";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import type { Workspace } from "@/lib/workspace";
import { RefreshContext } from "./shims/navigation";

type PageModule = { default: ComponentType<{ params?: Promise<Record<string, string>> }> };
const pages = import.meta.glob<PageModule>("../src/app/**/page.tsx");

/** "../src/app/rank-tracker/[id]/page.tsx" → "/rank-tracker/:id" */
function routeOf(file: string) {
  const p = file.replace("../src/app", "").replace(/\/page\.tsx$/, "").replace(/\[([^\]]+)\]/g, ":$1");
  return p === "" ? "/" : p;
}

/** A promise React's `use()` reads synchronously (already fulfilled), stable per params value. */
const paramCache = new Map<string, Promise<Record<string, string>>>();
function paramsPromise(params: Record<string, string>) {
  const key = JSON.stringify(params);
  let p = paramCache.get(key);
  if (!p) {
    const resolved = Promise.resolve(params) as Promise<Record<string, string>> & { status?: string; value?: unknown };
    resolved.status = "fulfilled";
    resolved.value = params;
    p = resolved;
    paramCache.set(key, p);
  }
  return p;
}

const lazyCache = new Map<() => Promise<PageModule>, ComponentType<{ params?: Promise<Record<string, string>> }>>();
function Page({ load }: { load: () => Promise<PageModule> }) {
  let Comp = lazyCache.get(load);
  if (!Comp) {
    Comp = lazy(load);
    lazyCache.set(load, Comp);
  }
  const params = useParams() as Record<string, string>;
  return <Comp params={paramsPromise(params)} />;
}

/** Keeps a crash inside one page from blanking the whole window; resets when the route changes. */
class PageBoundary extends Component<{ path: string; children: ReactNode }, { error: Error | null; path: string }> {
  state = { error: null as Error | null, path: this.props.path };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  static getDerivedStateFromProps(p: { path: string }, s: { error: Error | null; path: string }) {
    return p.path !== s.path ? { error: null, path: p.path } : null;
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card p-6 space-y-3">
        <div className="font-semibold">This page hit an error.</div>
        <pre className="mono text-xs text-bad whitespace-pre-wrap">{String(this.state.error.message || this.state.error)}</pre>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}

function cookieWs() {
  const m = document.cookie.match(/(?:^|;\s*)ws=(\d+)/);
  return m ? Number(m[1]) : 0;
}

function Shell({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [dfsReady, setDfsReady] = useState(true);
  useEffect(() => {
    fetch("/api/workspaces").then((r) => r.json()).then((w) => Array.isArray(w) && setWorkspaces(w)).catch(() => {});
    fetch("/api/settings").then((r) => r.json()).then((s) => setDfsReady(Boolean(s?.dfs_login && s?.dfs_password))).catch(() => {});
  }, []);
  const wanted = cookieWs();
  const current = workspaces.some((w) => w.id === wanted) ? wanted : workspaces[0]?.id ?? 1;
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar workspaces={workspaces} current={current} dfsReady={dfsReady} />
        <main className="flex-1 p-5 max-w-[1600px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}

function App() {
  const [epoch, setEpoch] = useState(0);
  const refresh = useCallback(() => setEpoch((e) => e + 1), []);
  const location = useLocation();
  const routes = useMemo(() => Object.entries(pages).map(([file, load]) => ({ path: routeOf(file), load })), []);
  // Block body on purpose: window.scrollTo returns a Promise in current engines, and an effect's return value is
  // called as its cleanup, which crashed the whole app on the next navigation.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);
  return (
    <RefreshContext.Provider value={refresh}>
      <Shell key={epoch}>
        <PageBoundary path={location.pathname}>
        <Suspense fallback={<div className="text-muted p-4">Loading…</div>}>
          <Routes>
            {routes.map((r) => (
              <Route key={r.path} path={r.path} element={<Page load={r.load} />} />
            ))}
            <Route path="*" element={<div className="card p-6">Page not found.</div>} />
          </Routes>
        </Suspense>
        </PageBoundary>
      </Shell>
    </RefreshContext.Provider>
  );
}

/**
 * Desktop app only: the app window cannot show other sites or new tabs, so a click on an external link (or any
 * target="_blank" link) asks the local server to open it in the default browser (`/api/open-url`).
 */
function routeLinksToBrowser() {
  const handler = (e: MouseEvent) => {
    if (e.type === "auxclick" && e.button !== 1) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    const url = new URL(a.href, window.location.href);
    if (!/^(https?|mailto):$/.test(url.protocol)) return;
    if (url.origin === window.location.origin && a.target !== "_blank") return;
    e.preventDefault();
    e.stopPropagation();
    fetch("/api/open-url", { method: "POST", headers: { "content-type": "application/json", "x-serpwhale-open": "1" }, body: JSON.stringify({ url: url.href }) }).catch(() => {});
  };
  document.addEventListener("click", handler, true);
  document.addEventListener("auxclick", handler, true);
}
fetch("/api/app-info")
  .then((r) => r.json())
  .then((info: { desktop?: boolean }) => {
    if (info?.desktop) routeLinksToBrowser();
  })
  .catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
