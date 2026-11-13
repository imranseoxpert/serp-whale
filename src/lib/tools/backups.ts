import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getDb, DB_PATH, DATA_DIR } from "../db";
import { getSetting } from "../settings";

function key() { const p = getSetting("app_password") || "seo-forge-default-key"; return crypto.scryptSync(p, "seo-forge-backup", 32); }
export function encrypt(buf: Buffer) { const iv = crypto.randomBytes(16); const c = crypto.createCipheriv("aes-256-gcm", key(), iv); const enc = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([Buffer.from("SFENC1"), iv, c.getAuthTag(), enc]); }
export function decrypt(buf: Buffer) { if (buf.subarray(0, 6).toString() !== "SFENC1") return buf; const iv = buf.subarray(6, 22), tag = buf.subarray(22, 38), data = buf.subarray(38); const d = crypto.createDecipheriv("aes-256-gcm", key(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(data), d.final()]); }

function s3Client() { return import("@aws-sdk/client-s3").then(({ S3Client }) => new S3Client({ region: getSetting("backup_s3_region", "auto"), endpoint: getSetting("backup_s3_endpoint") || undefined, forcePathStyle: !!getSetting("backup_s3_endpoint"), credentials: { accessKeyId: getSetting("backup_s3_key"), secretAccessKey: getSetting("backup_s3_secret") } })); }

export async function createBackup(destination: "local" | "s3" = "local") {
  const db = getDb();
  const tmp = path.join(DATA_DIR, `backup-${Date.now()}.sqlite`);
  await db.backup(tmp);
  let buf = fs.readFileSync(tmp); fs.rmSync(tmp);
  const enc = getSetting("backup_encrypt") === "1";
  if (enc) buf = encrypt(buf);
  const name = `seo-forge-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.sqlite${enc ? ".enc" : ""}`;
  let stored = "";
  try {
    if (destination === "s3") {
      const { PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
      const s3 = await s3Client(); const bucket = getSetting("backup_s3_bucket");
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `seo-forge/${name}`, Body: buf }));
      stored = `s3://${bucket}/seo-forge/${name}`;
      const l = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "seo-forge/" }));
      const keys = (l.Contents ?? []).map((c) => c.Key!).sort();
      while (keys.length > 14) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: keys.shift()! })); // keep the last 14 versions
    } else {
      const dir = getSetting("backup_dir") || path.join(DATA_DIR, "backups");
      fs.mkdirSync(dir, { recursive: true });
      stored = path.join(dir, name); fs.writeFileSync(stored, buf);
      const files = fs.readdirSync(dir).filter((f) => f.startsWith("seo-forge-")).sort();
      while (files.length > 14) fs.rmSync(path.join(dir, files.shift()!)); // keep the last 14 versions
    }
    db.prepare("INSERT INTO backups (destination, path, size, status) VALUES (?,?,?,?)").run(destination, stored, buf.length, "ok");
    return { path: stored, size: buf.length };
  } catch (e) { db.prepare("INSERT INTO backups (destination, path, size, status, error) VALUES (?,?,?,?,?)").run(destination, name, buf.length, "error", (e as Error).message); throw e; }
}

export function listBackups() { return getDb().prepare("SELECT * FROM backups ORDER BY id DESC LIMIT 50").all(); }
export function localBackupFiles() { const dir = getSetting("backup_dir") || path.join(DATA_DIR, "backups"); if (!fs.existsSync(dir)) return []; return fs.readdirSync(dir).filter((f) => f.startsWith("seo-forge-")).sort().reverse().map((f) => ({ name: f, path: path.join(dir, f), size: fs.statSync(path.join(dir, f)).size })); }

/** Restore: stage the file next to the live DB; the user swaps it in while the app is stopped. */
export function restoreFrom(buf: Buffer) {
  const data = decrypt(buf);
  if (data.subarray(0, 16).toString() !== "SQLite format 3\0") throw new Error("Not a valid SQLite backup (wrong app password for an encrypted file?)");
  const target = DB_PATH + ".restore";
  fs.writeFileSync(target, data);
  return { staged: target, note: "Stop the app, replace data/seo-forge.sqlite with the .restore file (remove the -wal/-shm files), then start the app again." };
}

export function runScheduledBackup() {
  const days = Number(getSetting("backup_days", "0")); if (!days) return;
  const last = getDb().prepare("SELECT created_at FROM backups WHERE status='ok' ORDER BY id DESC LIMIT 1").get() as { created_at: string } | undefined;
  if (last && Date.now() - new Date(last.created_at + "Z").getTime() < days * 86400000) return;
  createBackup(getSetting("backup_s3_bucket") ? "s3" : "local").catch(console.error);
}
