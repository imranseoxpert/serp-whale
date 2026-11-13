import crypto from "node:crypto";
import { getDb } from "../db";
export function createShare(ownerType: string, ownerId: number, o: { password?: string; title?: string; logo?: string }) {
  const token = crypto.randomBytes(12).toString("hex");
  getDb().prepare("INSERT INTO shared_reports (token, owner_type, owner_id, password, title, logo) VALUES (?,?,?,?,?,?)").run(token, ownerType, ownerId, o.password ? crypto.createHash("sha256").update(o.password).digest("hex") : null, o.title ?? null, o.logo ?? null);
  return token;
}
export function getShare(token: string) { return getDb().prepare("SELECT * FROM shared_reports WHERE token=?").get(token) as { id: number; token: string; owner_type: string; owner_id: number; password: string | null; title: string | null; logo: string | null; created_at: string } | undefined; }
export function checkPassword(s: { password: string | null }, pw?: string) { return !s.password || (pw && crypto.createHash("sha256").update(pw).digest("hex") === s.password); }
