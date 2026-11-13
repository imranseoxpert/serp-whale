import { handler, body } from "@/lib/api";
import { getAllSettings, setSetting, SETTING_KEYS, type SettingKey, SECRET_KEYS } from "@/lib/settings";
import { getDb } from "@/lib/db";

export const GET = handler(async () => getAllSettings(true));

export const POST = handler(async (req) => {
  const b = await body<Record<string, string>>(req);
  for (const [k, v] of Object.entries(b)) {
    if (!SETTING_KEYS.includes(k as SettingKey)) continue;
    if (SECRET_KEYS.includes(k as SettingKey) && v.startsWith("••••")) continue; // untouched masked value
    setSetting(k as SettingKey, v ?? "");
  }
  if (b.dfs_login !== undefined || b.dfs_password !== undefined) getDb().prepare("DELETE FROM locations").run();
  return { ok: true };
});
