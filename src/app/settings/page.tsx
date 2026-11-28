"use client";
import { useEffect, useState } from "react";
import { api, useApi } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Tabs } from "@/components/ui";
import { LocationPicker, LanguageSelect, type Loc } from "@/components/pickers";
import { METRIC_SOURCES } from "@/lib/shared/metrics";

type S = Record<string, string>;

function In({ k, type = "text", placeholder, hint, label, s, set }: { k: string; type?: string; placeholder?: string; hint?: string; label: string; s: S; set: (k: string, v: string) => void }) {
  return <Field label={label} hint={hint}><input className="input" type={type} placeholder={placeholder} value={s[k] ?? ""} onChange={(e) => set(k, e.target.value)} /></Field>;
}

export default function SettingsPage() {
  const { data, reload } = useApi<S>("/api/settings");
  const [s, setS] = useState<S>({});
  const [tab, setTab] = useState("dfs");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sa = useApi<{ id: number; name: string; client_email: string }[]>("/api/service-accounts");
  useEffect(() => { if (data) setS(data); }, [data]);
  const set = (k: string, v: string) => setS((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setSaving(true); setErr(null); setMsg(null);
    try { await api("/api/settings", { body: s }); setMsg("Saved."); reload(); } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  const test = async (what: string) => {
    setErr(null); setMsg(null);
    try { await api("/api/settings", { body: s }); const r = await api<{ message: string }>("/api/settings/test", { body: { what } }); setMsg(r.message); } catch (e) { setErr((e as Error).message); }
  };
  const loc: Loc | null = s.default_location_code ? { location_code: Number(s.default_location_code), location_name: s.default_location_name ?? "" } : null;
  const addSa = async (file: File) => {
    const text = await file.text();
    try { await api("/api/service-accounts", { body: { name: file.name.replace(/\.json$/, ""), json: text } }); sa.reload(); setMsg("Service account added."); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Page title="Settings" desc="API keys and integrations are shared across workspaces. Secrets are stored in the local SQLite database only." actions={<Button variant="primary" loading={saving} onClick={save}>Save</Button>}>
      <ErrorBox error={err} />
      {msg && <div className="rounded-md border border-green-200 bg-green-50 text-green-800 text-sm px-3 py-2 my-2">{msg}</div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "dfs", label: "Data source (DataForSEO)" }, { id: "ai", label: "AI providers" }, { id: "nlp", label: "NLP" }, { id: "google", label: "Google" }, { id: "indexing", label: "Indexing" }, { id: "smtp", label: "Email (SMTP)" }, { id: "wp", label: "WordPress" }, { id: "backup", label: "Backups" }, { id: "brand", label: "Branding & reports" }, { id: "access", label: "Remote access" }, { id: "proxies", label: "Proxies" }]} />
      {tab === "dfs" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card title="DataForSEO credentials">
            <In s={s} set={set} k="dfs_login" label="API login" placeholder="you@example.com" />
            <In s={s} set={set} k="dfs_password" label="API password" type="password" hint="From app.dataforseo.com → API Access" />
            <label className="inline-flex items-center gap-2 text-sm mt-2"><input type="checkbox" checked={s.dfs_sandbox === "1"} onChange={(e) => set("dfs_sandbox", e.target.checked ? "1" : "")} /> Use sandbox (free test data, not real results)</label>
            <div className="mt-3"><Button onClick={() => test("dfs")}>Test connection</Button></div>
          </Card>
          <Card title="Defaults">
            <Field label="Default keyword metrics source">
              <select className="input" value={s.dfs_default_metrics_source ?? "labs"} onChange={(e) => set("dfs_default_metrics_source", e.target.value)}>
                {METRIC_SOURCES.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.pricePer1k})</option>)}
              </select>
            </Field>
            <In s={s} set={set} k="dfs_cache_days" label="Cache DataForSEO responses (days)" type="number" hint="0 disables. Identical requests inside the window are served from the local cache for free." />
            <Field label="Default location"><LocationPicker value={loc} onChange={(l) => { set("default_location_code", String(l.location_code)); set("default_location_name", l.location_name); }} /></Field>
            <Field label="Default language"><LanguageSelect value={s.default_language_code ?? "en"} onChange={(v) => set("default_language_code", v)} /></Field>
          </Card>
        </div>
      )}
      {tab === "ai" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card title="Keys">
            <In s={s} set={set} k="openai_key" label="OpenAI API key" type="password" />
            <In s={s} set={set} k="anthropic_key" label="Anthropic API key" type="password" />
            <In s={s} set={set} k="openrouter_key" label="OpenRouter API key" type="password" />
            <In s={s} set={set} k="gemini_key" label="Google Gemini API key" type="password" />
            <In s={s} set={set} k="ollama_url" label="Ollama URL (local models)" placeholder="http://localhost:11434" />
          </Card>
          <Card title="Models">
            <In s={s} set={set} k="ai_model" label="Default chat model" placeholder="openai:gpt-4.1-mini" hint="Format provider:model — e.g. anthropic:claude-sonnet-4-5, openrouter:google/gemini-2.5-flash, gemini:gemini-2.5-flash, ollama:llama3.1" />
            <In s={s} set={set} k="embedding_model" label="Embedding model" placeholder="openai:text-embedding-3-small" hint="or ollama:nomic-embed-text for fully local embeddings" />
            <div className="mt-3"><Button onClick={() => test("ai")}>Test AI model</Button></div>
          </Card>
        </div>
      )}
      {tab === "nlp" && (
        <Card title="NLP providers (entity & topic extraction, sentiment)">
          <div className="grid md:grid-cols-3 gap-4">
            <In s={s} set={set} k="google_nlp_key" label="Google Cloud Natural Language API key" type="password" hint="Also powers sentiment in the LLM Rank Tracker" />
            <In s={s} set={set} k="textrazor_key" label="TextRazor API key" type="password" hint="Free tier: 500 requests/day" />
            <In s={s} set={set} k="dandelion_key" label="Dandelion API token" type="password" />
          </div>
        </Card>
      )}
      {tab === "google" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card title="Google Cloud keys">
            <In s={s} set={set} k="google_places_key" label="Places API (New) key" hint="Business search for GMB Rank Tracker and Reviews Fetcher" />
            <In s={s} set={set} k="google_maps_js_key" label="Maps JavaScript API key (optional)" hint="Only for interactive Google-styled map exports. The app itself renders maps with OpenStreetMap tiles." />
          </Card>
          <Card title="Service accounts (Search Console, Indexing API, GA4, Drive)">
            <p className="text-xs text-muted mb-2">Create a service account in Google Cloud, download its JSON key, then add the service-account email as a user in Search Console (Owner for indexing), GA4 (Viewer) or share a Drive folder with it.</p>
            <input type="file" accept="application/json" onChange={(e) => e.target.files?.[0] && addSa(e.target.files[0])} />
            <ul className="mt-3 text-sm divide-y divide-line">
              {(sa.data ?? []).map((a) => <li key={a.id} className="py-1.5 flex items-center gap-2"><span className="font-medium">{a.name}</span><span className="text-muted text-xs truncate">{a.client_email}</span><button className="btn btn-sm btn-danger ml-auto" onClick={async () => { if (confirm("Remove?")) { await api(`/api/service-accounts?id=${a.id}`, { method: "DELETE" }); sa.reload(); } }}>Remove</button></li>)}
            </ul>
          </Card>
        </div>
      )}
      {tab === "indexing" && (
        <Card title="Indexing">
          <div className="grid md:grid-cols-2 gap-4">
            <In s={s} set={set} k="indexnow_key" label="IndexNow key" hint="Any 8–128 char hex/alphanumeric string. Host it at https://yourdomain/{key}.txt containing the key." />
            <In s={s} set={set} k="bing_webmaster_key" label="Bing Webmaster Tools API key (optional)" type="password" />
          </div>
        </Card>
      )}
      {tab === "smtp" && (
        <Card title="SMTP (automation emails, review alerts)">
          <div className="grid md:grid-cols-3 gap-4">
            <In s={s} set={set} k="smtp_host" label="Host" /><In s={s} set={set} k="smtp_port" label="Port" placeholder="587" /><In s={s} set={set} k="smtp_from" label="From address" />
            <In s={s} set={set} k="smtp_user" label="Username" /><In s={s} set={set} k="smtp_pass" label="Password" type="password" />
          </div>
        </Card>
      )}
      {tab === "wp" && (
        <Card title="WordPress integration (apply metadata & internal links)">
          <div className="grid md:grid-cols-3 gap-4">
            <In s={s} set={set} k="wp_url" label="Site URL" placeholder="https://example.com" /><In s={s} set={set} k="wp_user" label="Username" /><In s={s} set={set} k="wp_app_password" label="Application password" type="password" hint="Users → Profile → Application Passwords" />
          </div>
        </Card>
      )}
      {tab === "backup" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Card title="Local backups">
            <In s={s} set={set} k="backup_dir" label="Backup folder" placeholder="/Users/you/Backups/seo-forge" />
            <In s={s} set={set} k="backup_days" label="Automatic backup every N days (0 = off)" type="number" />
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={s.backup_encrypt === "1"} onChange={(e) => set("backup_encrypt", e.target.checked ? "1" : "")} /> Encrypt backups (AES-256, key derived from the app password)</label>
          </Card>
          <Card title="S3 / R2 / Spaces / MinIO">
            <In s={s} set={set} k="backup_s3_endpoint" label="Endpoint" placeholder="https://<account>.r2.cloudflarestorage.com (blank for AWS)" />
            <In s={s} set={set} k="backup_s3_region" label="Region" placeholder="auto" /><In s={s} set={set} k="backup_s3_bucket" label="Bucket" />
            <In s={s} set={set} k="backup_s3_key" label="Access key" type="password" /><In s={s} set={set} k="backup_s3_secret" label="Secret key" type="password" />
          </Card>
        </div>
      )}
      {tab === "brand" && (
        <Card title="White-label branding for client reports">
          <div className="grid md:grid-cols-3 gap-4">
            <In s={s} set={set} k="brand_name" label="Agency / brand name" /><In s={s} set={set} k="brand_logo" label="Logo URL" /><In s={s} set={set} k="report_domain" label="Public report base URL" placeholder="https://reports.youragency.com" hint="Used when generating share links (default: this server's address)" />
          </div>
        </Card>
      )}
      {tab === "access" && (
        <Card title="Remote access">
          <p className="text-sm text-muted mb-2">SERP Whale is already a web app. To use it from other devices, run it on a machine reachable by them (or expose it with a tunnel such as Cloudflare Tunnel / Tailscale) and set an app password so only you and your team can open it. Team members sign in with their personal tokens from the Team page.</p>
          <In s={s} set={set} k="app_password" label="App password (leave empty to disable login)" type="password" />
        </Card>
      )}
      {tab === "proxies" && (
        <Card title="Proxies for own-IP scraping">
          <Field label="Proxy list (one per line, http://user:pass@host:port)"><textarea className="input h-40 font-mono text-xs" value={s.proxies ?? ""} onChange={(e) => set("proxies", e.target.value)} /></Field>
          <div className="grid md:grid-cols-2 gap-4 mt-2"><In s={s} set={set} k="proxy_workers" label="Workers (1–50)" type="number" /><In s={s} set={set} k="proxy_delay" label="Request delay (seconds)" type="number" /></div>
        </Card>
      )}
    </Page>
  );
}
