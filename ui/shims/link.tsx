// next/link → react-router Link (external and hash links stay plain anchors).
import { forwardRef, type AnchorHTMLAttributes, type ReactNode } from "react";
import { Link as RouterLink } from "react-router";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string | { pathname?: string; query?: Record<string, string> }; prefetch?: boolean; replace?: boolean; scroll?: boolean; children?: ReactNode };

function toHref(h: Props["href"]): string {
  if (typeof h === "string") return h;
  const q = h.query ? "?" + new URLSearchParams(h.query).toString() : "";
  return (h.pathname ?? "") + q;
}

const Link = forwardRef<HTMLAnchorElement, Props>(function Link({ href, prefetch, scroll, replace, ...rest }, ref) {
  void prefetch;
  void scroll;
  const to = toHref(href);
  if (/^(https?:|mailto:|tel:|#)/.test(to) || rest.target === "_blank" || rest.download !== undefined) return <a ref={ref} href={to} {...rest} />;
  return <RouterLink ref={ref} to={to} replace={replace} {...rest} />;
});

export default Link;
