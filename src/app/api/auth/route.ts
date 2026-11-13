import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { getSetting } from "@/lib/settings";

const sign = (v: string) => crypto.createHmac("sha256", getSetting("app_password") || "none").update(v).digest("hex");

export async function GET() { const pw = getSetting("app_password"); const res = NextResponse.json({ required: !!pw }); res.cookies.set("sf_required", pw ? "1" : "0", { path: "/", maxAge: 31536000 }); return res; }

export async function POST(req: Request) {
  const b = (await req.json()) as { password?: string; token?: string };
  const pw = getSetting("app_password");
  let who = ""; let role = "owner";
  if (b.password && pw && crypto.timingSafeEqual(Buffer.from(b.password.padEnd(64)), Buffer.from(pw.padEnd(64)))) who = "owner";
  else if (b.token) { const m = getDb().prepare("SELECT name, role FROM team_members WHERE token=?").get(b.token) as { name: string; role: string } | undefined; if (m) { who = m.name; role = m.role; getDb().prepare("UPDATE team_members SET last_seen=datetime('now') WHERE token=?").run(b.token); } }
  if (!who) return NextResponse.json({ error: "Invalid password or token" }, { status: 401 });
  getDb().prepare("INSERT INTO activity_log (member, action, detail) VALUES (?,?,?)").run(who, "login", role);
  const res = NextResponse.json({ ok: true, who, role });
  res.cookies.set("sf_auth", `${who}:${role}:${sign(who + role)}`, { path: "/", httpOnly: true, sameSite: "lax", maxAge: 30 * 86400 });
  res.cookies.set("sf_required", "1", { path: "/", maxAge: 31536000 });
  return res;
}
export async function DELETE() { const res = NextResponse.json({ ok: true }); res.cookies.set("sf_auth", "", { path: "/", maxAge: 0 }); return res; }
