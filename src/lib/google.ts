import { JWT } from "google-auth-library";
import { getDb } from "./db";

export type SA = { id: number; name: string; client_email: string; json: string };

export function serviceAccounts(): SA[] { return getDb().prepare("SELECT * FROM service_accounts ORDER BY id").all() as SA[]; }

const clients = new Map<string, JWT>();
export function jwtFor(saId: number, scopes: string[]): JWT {
  const key = `${saId}:${scopes.join(",")}`;
  if (clients.has(key)) return clients.get(key)!;
  const sa = getDb().prepare("SELECT * FROM service_accounts WHERE id=?").get(saId) as SA | undefined;
  if (!sa) throw new Error("Service account not found. Add one in Settings → Google.");
  const creds = JSON.parse(sa.json);
  const c = new JWT({ email: creds.client_email, key: creds.private_key, scopes });
  clients.set(key, c);
  return c;
}

export async function gapi<T = Record<string, unknown>>(saId: number, scopes: string[], url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const client = jwtFor(saId, scopes);
  const { token } = await client.getAccessToken();
  const r = await fetch(url, { method: init?.method ?? (init?.body ? "POST" : "GET"), headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: init?.body ? JSON.stringify(init.body) : undefined });
  const text = await r.text();
  let j: T & { error?: { message?: string } };
  try { j = JSON.parse(text); } catch { throw new Error(`Google API ${r.status}: ${text.slice(0, 200)}`); }
  if (!r.ok) throw new Error(j.error?.message ?? `Google API ${r.status}`);
  return j;
}

export const SCOPES = {
  gsc: ["https://www.googleapis.com/auth/webmasters.readonly"],
  gscFull: ["https://www.googleapis.com/auth/webmasters"],
  indexing: ["https://www.googleapis.com/auth/indexing"],
  ga4: ["https://www.googleapis.com/auth/analytics.readonly"],
  drive: ["https://www.googleapis.com/auth/drive.file"],
};
