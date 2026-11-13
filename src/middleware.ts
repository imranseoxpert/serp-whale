import { NextResponse, type NextRequest } from "next/server";

/** App password / team token gate. Secrets are compared in the /api/auth route (Node runtime); here we only check the cookie exists. */
export function middleware(req: NextRequest) {
  const p = req.nextUrl.pathname;
  if (p.startsWith("/share/") || p.startsWith("/api/share/") || p.startsWith("/api/mcp") || p === "/login" || p.startsWith("/api/auth") || p.startsWith("/_next") || p === "/favicon.ico") return NextResponse.next();
  const needs = process.env.SEO_FORGE_REQUIRE_LOGIN === "1" || req.cookies.get("sf_required")?.value === "1";
  if (!needs) return NextResponse.next();
  if (req.cookies.get("sf_auth")?.value) return NextResponse.next();
  if (p.startsWith("/api/")) return new NextResponse("Unauthorized", { status: 401 });
  return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(p)}`, req.url));
}
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
