// Copies static assets into the Next.js standalone output and checks the native SQLite binary is present.
import fs from "node:fs";
import path from "node:path";
const root = process.cwd();
const sa = path.join(root, ".next", "standalone");
if (!fs.existsSync(path.join(sa, "server.js"))) throw new Error("Run `next build` first (.next/standalone/server.js missing)");
const copy = (from, to) => { if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true }); };
copy(path.join(root, ".next", "static"), path.join(sa, ".next", "static"));
copy(path.join(root, "public"), path.join(sa, "public"));
for (const leftover of ["data", ".env", ".env.local"]) { const p = path.join(sa, leftover); if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }
// better-sqlite3 ships N-API prebuilds for every platform; the same file loads in Node and Electron.
const prebuilds = path.join(sa, "node_modules", "better-sqlite3", "prebuilds");
const need = ["darwin-arm64.node", "darwin-x64.node", "win32-x64.node"];
const missing = need.filter((f) => !fs.existsSync(path.join(prebuilds, f)));
if (missing.length) throw new Error(`better-sqlite3 prebuilds missing from standalone output: ${missing.join(", ")}`);
console.log("standalone server ready:", sa);
