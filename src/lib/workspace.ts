import { cookies } from "next/headers";
import { getDb } from "./db";

export type Workspace = { id: number; name: string; logo: string | null; position: number };

export function listWorkspaces(): Workspace[] {
  return getDb().prepare("SELECT id, name, logo, position FROM workspaces ORDER BY position, id").all() as Workspace[];
}

export async function currentWorkspaceId(): Promise<number> {
  const c = await cookies();
  const v = Number(c.get("ws")?.value);
  const list = listWorkspaces();
  if (v && list.some((w) => w.id === v)) return v;
  return list[0]?.id ?? 1;
}

export function workspaceIdFromRequest(req: Request): number {
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(/(?:^|;\s*)ws=(\d+)/);
  const v = Number(m?.[1]);
  const list = listWorkspaces();
  if (v && list.some((w) => w.id === v)) return v;
  return list[0]?.id ?? 1;
}
