// SPA entry (ADR-002): file-based routes from src/app/**/page.tsx, the root layout from src/app/layout.tsx
// rebuilt on the client, and Next-style `params` promises for pages that call `use(params)`.
import "../src/app/globals.css";
import { StrictMode, Suspense, lazy, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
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
  useEffect(() => window.scrollTo(0, 0), [location.pathname]);
  return (
    <RefreshContext.Provider value={refresh}>
      <Shell key={epoch}>
        <Suspense fallback={<div className="text-muted p-4">Loading…</div>}>
          <Routes>
            {routes.map((r) => (
              <Route key={r.path} path={r.path} element={<Page load={r.load} />} />
            ))}
            <Route path="*" element={<div className="card p-6">Page not found.</div>} />
          </Routes>
        </Suspense>
      </Shell>
    </RefreshContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
