// next/navigation for the SPA. refresh() remounts the layout and page (re-fetching their data), like Next's
// server-component refresh.
import { useLocation, useNavigate, useParams as useRouterParams, useSearchParams as useRouterSearch } from "react-router";
import { createContext, useContext, useMemo } from "react";

export const RefreshContext = createContext<() => void>(() => window.location.reload());

export function useRouter() {
  const navigate = useNavigate();
  const refresh = useContext(RefreshContext);
  return useMemo(
    () => ({
      push: (href: string) => navigate(href),
      replace: (href: string) => navigate(href, { replace: true }),
      back: () => navigate(-1),
      forward: () => navigate(1),
      refresh,
      prefetch: () => {},
    }),
    [navigate, refresh],
  );
}

export function usePathname() {
  return useLocation().pathname;
}

export function useSearchParams() {
  return useRouterSearch()[0];
}

export function useParams<T extends Record<string, string>>() {
  return useRouterParams() as T;
}

export function redirect(href: string): never {
  window.location.assign(href);
  throw new Error("redirect");
}

export function notFound(): never {
  throw new Error("Not found");
}
