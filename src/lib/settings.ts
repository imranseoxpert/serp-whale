import { getDb } from "./db";

export const SETTING_KEYS = [
  "dfs_login", "dfs_password", "dfs_sandbox", "dfs_default_metrics_source", "dfs_cache_days",
  "default_location_code", "default_location_name", "default_language_code",
  "openai_key", "anthropic_key", "openrouter_key", "gemini_key", "ollama_url", "ai_model", "embedding_model",
  "google_nlp_key", "textrazor_key", "dandelion_key", "google_places_key", "google_maps_js_key",
  "indexnow_key", "bing_webmaster_key",
  "smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_from",
  "wp_url", "wp_user", "wp_app_password",
  "backup_dir", "backup_s3_endpoint", "backup_s3_bucket", "backup_s3_key", "backup_s3_secret", "backup_s3_region", "backup_days", "backup_encrypt",
  "app_password", "brand_name", "brand_logo", "report_domain",
  "proxies", "proxy_workers", "proxy_delay",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const SECRET_KEYS: SettingKey[] = ["dfs_password", "openai_key", "anthropic_key", "openrouter_key", "gemini_key", "google_nlp_key", "textrazor_key", "dandelion_key", "google_places_key", "google_maps_js_key", "indexnow_key", "bing_webmaster_key", "smtp_pass", "wp_app_password", "backup_s3_secret", "backup_s3_key", "app_password", "proxies"];

export function getSetting(key: SettingKey, fallback = ""): string {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? process.env[key.toUpperCase()] ?? fallback;
}

export function setSetting(key: SettingKey, value: string) {
  getDb().prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function getAllSettings(maskSecrets = true): Record<string, string> {
  const rows = getDb().prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const out: Record<string, string> = {};
  for (const r of rows) {
    out[r.key] = maskSecrets && SECRET_KEYS.includes(r.key as SettingKey) && r.value ? "••••••••" + r.value.slice(-4) : r.value;
  }
  return out;
}

export function defaults() {
  return {
    location_code: Number(getSetting("default_location_code", "2840")),
    location_name: getSetting("default_location_name", "United States"),
    language_code: getSetting("default_language_code", "en"),
  };
}
