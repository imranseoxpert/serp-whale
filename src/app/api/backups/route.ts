import { handler, body } from "@/lib/api";
import { createBackup, listBackups, localBackupFiles, restoreFrom } from "@/lib/tools/backups";
export const GET = handler(async () => ({ history: listBackups(), files: localBackupFiles() }));
export const POST = handler(async (req) => { const ct = req.headers.get("content-type") ?? ""; if (ct.includes("multipart/form-data")) { const fd = await req.formData(); const f = fd.get("file") as File | null; if (!f) throw new Error("No file"); return restoreFrom(Buffer.from(await f.arrayBuffer())); } const b = await body<{ destination?: "local" | "s3"; restorePath?: string }>(req); if (b.restorePath) { const fs = await import("node:fs"); return restoreFrom(fs.readFileSync(b.restorePath)); } return createBackup(b.destination ?? "local"); });
