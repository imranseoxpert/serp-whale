import { NextResponse } from "next/server";
import { workspaceIdFromRequest } from "./workspace";

export function ok(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, init);
}

export function fail(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

/** Wrap an API handler: catches errors, exposes workspace id. */
export function handler(fn: (req: Request, ctx: { ws: number; params: Record<string, string> }) => Promise<Response | unknown>) {
  return async (req: Request, context: { params: Promise<Record<string, string>> }) => {
    try {
      const params = context?.params ? await context.params : {};
      const ws = workspaceIdFromRequest(req);
      const r = await fn(req, { ws, params });
      if (r instanceof Response) return r;
      return ok(r);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(req.url, msg);
      return fail(msg, 500);
    }
  };
}

export function csvResponse(csv: string, filename: string) {
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"` } });
}

export function num(v: unknown, d = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
