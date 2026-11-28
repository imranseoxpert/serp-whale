import { getDb, j } from "../db";
import { getSetting } from "../settings";

export type Action = { type: "webhook"; url: string; secret?: string } | { type: "email"; to: string; subject?: string; template?: string } | { type: "pdf"; folder?: string };
export type Automation = { id: number; workspace_id: number; name: string; trigger: string; target_id: number | null; actions: string; enabled: number; created_at: string };
export const TRIGGERS = [
  { id: "rank_tracker_done", name: "Organic Rank Tracker run finished" }, { id: "gmb_tracker_done", name: "GMB Rank Tracker run finished" }, { id: "llm_tracker_done", name: "LLM Rank Tracker run finished" }, { id: "reviews_done", name: "Google Business Reviews snapshot finished" }, { id: "report_done", name: "Any report/job finished" },
];

function render(tpl: string, vars: Record<string, unknown>) { return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vars[k] ?? "")); }

async function buildPayload(trigger: string, targetId: number, extra: Record<string, unknown>) {
  const db = getDb();
  const base: Record<string, unknown> = { trigger, targetId, ...extra, at: new Date().toISOString(), appUrl: getSetting("report_domain", "http://localhost:3000") };
  if (trigger === "rank_tracker_done") { const { overview } = await import("./rank-tracker"); const o = overview(targetId); const last = o.series[o.series.length - 1]; Object.assign(base, { name: o.tracker.name, domain: o.tracker.domain, avgPosition: last?.avg_position, visibility: last?.visibility, top3: last?.top3, top10: last?.top10, improved: o.distribution.improved, declined: o.distribution.declined, new: o.distribution.new, lost: o.distribution.lost, link: `${base.appUrl}/rank-tracker/${targetId}`, reportLink: `${base.appUrl}/rank-tracker/${targetId}/report`, keywords: o.rows.map((r) => ({ keyword: r.keyword, position: r.position, diff: r.diff, url: r.url })) }); }
  if (trigger === "gmb_tracker_done") { const { gmbOverview } = await import("./gmb-tracker"); const o = gmbOverview(targetId); Object.assign(base, { name: o.tracker.name, business: o.tracker.business_name, arp: o.last?.arp, atrp: o.last?.atrp, solv: o.last?.solv, top3: o.last?.top3, link: `${base.appUrl}/gmb-tracker/${targetId}` }); }
  if (trigger === "llm_tracker_done") { const { llmOverview } = await import("./llm-tracker"); const o = llmOverview(targetId); Object.assign(base, { name: o.tracker.name, visibility: o.me?.visibility, avgPosition: o.me?.avg_position, citations: o.me?.citations, link: `${base.appUrl}/llm-rank-tracker/${targetId}` }); }
  if (trigger === "reviews_done") { const { fetcherDetail } = await import("./reviews"); const d = fetcherDetail(targetId); const snap = d.snapshots[0] as Record<string, unknown> | undefined; const newReviews = d.reviews.filter((r) => r.last_snapshot_id === snap?.id && r.first_snapshot_id === snap?.id); Object.assign(base, { businessName: d.fetcher.name, address: d.fetcher.address, placeID: d.fetcher.place_id, newReviewsCount: newReviews.length, averageRating: snap?.rating, totalReviews: snap?.total_reviews, reviewsList: newReviews.map((r) => `${"★".repeat(Number(r.rating ?? 0))} ${r.reviewer}: ${String(r.text ?? "").slice(0, 200)}`).join("\n"), newReviews, link: `${base.appUrl}/reviews/${targetId}` }); }
  if (trigger === "report_done") { const r = db.prepare("SELECT id, tool, name, status, cost FROM reports WHERE id=?").get(targetId) as Record<string, unknown> | undefined; Object.assign(base, r ?? {}, { link: `${base.appUrl}/${r?.tool}/${targetId}` }); }
  return base;
}

export async function sendEmail(to: string, subject: string, text: string, html?: string) {
  const host = getSetting("smtp_host"); if (!host) throw new Error("SMTP not configured (Settings → Email)");
  const nodemailer = await import("nodemailer");
  const t = nodemailer.createTransport({ host, port: Number(getSetting("smtp_port", "587")), secure: getSetting("smtp_port") === "465", auth: getSetting("smtp_user") ? { user: getSetting("smtp_user"), pass: getSetting("smtp_pass") } : undefined });
  await t.sendMail({ from: getSetting("smtp_from", getSetting("smtp_user")), to, subject, text, html });
}

async function runAction(a: Action, payload: Record<string, unknown>, cfg: Record<string, unknown>): Promise<string> {
  if (a.type === "webhook") { const r = await fetch(a.url, { method: "POST", headers: { "content-type": "application/json", ...(a.secret ? { "x-seo-forge-secret": a.secret } : {}) }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) }); return `webhook ${a.url} → ${r.status}`; }
  if (a.type === "email") {
    const ratingThreshold = Number(cfg.ratingThreshold ?? 0); const includeAll = cfg.includeAllReviews !== false;
    if (payload.trigger === "reviews_done") { const list = (payload.newReviews as { rating: number }[]) ?? []; const matching = includeAll ? list : list.filter((r) => Number(r.rating) <= ratingThreshold); payload.newReviewsMatchingCount = matching.length; payload.ratingThreshold = ratingThreshold; if (!matching.length) return "email skipped: no matching new reviews"; }
    const subject = render(a.subject ?? "[SERP Whale] {{name}}{{businessName}} finished", payload);
    const text = render(a.template ?? "{{name}}{{businessName}}\nAverage position: {{avgPosition}}\nVisibility: {{visibility}}\nImproved: {{improved}} · Declined: {{declined}}\nNew reviews: {{newReviewsCount}}\n{{reviewsList}}\n\n{{link}}", payload);
    await sendEmail(a.to, subject, text);
    return `email → ${a.to}`;
  }
  if (a.type === "pdf") { const fs = await import("node:fs"); const path = await import("node:path"); const dir = a.folder || path.join(process.env.SEO_FORGE_DATA_DIR || path.join(process.cwd(), "data"), "exports"); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, `${String(payload.trigger)}-${payload.targetId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.html`); const rows = ((payload.keywords as { keyword: string; position: number | null; diff: number | null; url: string | null }[]) ?? []).map((k) => `<tr><td>${k.keyword}</td><td>${k.position ?? "100+"}</td><td>${k.diff ?? ""}</td><td>${k.url ?? ""}</td></tr>`).join(""); fs.writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><title>${payload.name ?? payload.businessName ?? "Report"}</title><style>body{font-family:system-ui;padding:32px}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #ddd;padding:4px;text-align:left}</style></head><body><h1>${getSetting("brand_name", "SERP Whale")} · ${payload.name ?? payload.businessName ?? ""}</h1><p>${payload.at}</p><p>Average position ${payload.avgPosition ?? payload.arp ?? ""} · Visibility ${payload.visibility ?? payload.solv ?? ""}</p>${rows ? `<table><tr><th>Keyword</th><th>Position</th><th>Change</th><th>URL</th></tr>${rows}</table>` : ""}</body></html>`); return `exported ${file} (open in a browser → Print → Save as PDF)`; }
  return "unknown action";
}

/** Fire all enabled automations matching a trigger. Actions run in sequence with up to 3 retries each. */
export async function fireTrigger(trigger: string, targetId: number, extra: Record<string, unknown> = {}) {
  const db = getDb();
  const autos = db.prepare("SELECT * FROM automations WHERE enabled=1 AND trigger=? AND (target_id IS NULL OR target_id=?)").all(trigger, targetId) as Automation[];
  if (!autos.length) return;
  const payload = await buildPayload(trigger, targetId, extra);
  for (const a of autos) {
    const actions = j<(Action & { config?: Record<string, unknown> })[]>(a.actions, []);
    const lines: string[] = []; let status = "ok";
    for (const act of actions) {
      let lastErr = "";
      for (let attempt = 1; attempt <= 3; attempt++) { try { lines.push(await runAction(act, { ...payload }, act.config ?? {})); lastErr = ""; break; } catch (e) { lastErr = (e as Error).message; await new Promise((r) => setTimeout(r, attempt * 2000)); } }
      if (lastErr) { lines.push(`${act.type} failed: ${lastErr}`); status = "error"; }
    }
    db.prepare("INSERT INTO automation_runs (automation_id, status, log) VALUES (?,?,?)").run(a.id, status, lines.join("\n"));
  }
}

export async function testAutomation(id: number) {
  const a = getDb().prepare("SELECT * FROM automations WHERE id=?").get(id) as Automation;
  const table = a.trigger === "gmb_tracker_done" ? "gmb_trackers" : a.trigger === "llm_tracker_done" ? "llm_trackers" : a.trigger === "reviews_done" ? "review_fetchers" : a.trigger === "report_done" ? "reports" : "rank_trackers";
  const target = a.target_id ?? (getDb().prepare(`SELECT id FROM ${table} WHERE workspace_id=? ORDER BY id DESC LIMIT 1`).get(a.workspace_id) as { id: number } | undefined)?.id;
  if (!target) throw new Error("No target available to build a sample payload");
  const payload = await buildPayload(a.trigger, target, { test: true });
  const lines: string[] = [];
  for (const act of j<(Action & { config?: Record<string, unknown> })[]>(a.actions, [])) { try { lines.push(await runAction(act, { ...payload }, act.config ?? {})); } catch (e) { lines.push(`${act.type} failed: ${(e as Error).message}`); } }
  getDb().prepare("INSERT INTO automation_runs (automation_id, status, log) VALUES (?,?,?)").run(id, "test", lines.join("\n"));
  return lines;
}
