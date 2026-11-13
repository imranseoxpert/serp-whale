import { getDb, j, nowIso, log } from "../db";
import { dfsOne } from "../dataforseo";
import { aiComplete, parseJsonLoose, aiConfigured } from "../ai";
import { getSetting } from "../settings";
import { domainOf, pMap } from "../util";

import { ENGINES, type Engine } from "../shared/engines";
export { ENGINES, type Engine };

export type Brand = { name: string; variants: string[]; website?: string; main?: boolean };
export type Tracker = { id: number; workspace_id: number; name: string; brands: string; competitors: string; engines: string; location_code: number; language_code: string; terms: string; model_name: string; schedule_days: number; last_run_at: string | null; tags: string; created_at: string };
export type Mention = { brand: string; position: number; count: number; snippet: string; sentiment?: number | null };
export type Citation = { url: string; domain: string; title?: string };

export function getLlm(id: number) { return getDb().prepare("SELECT * FROM llm_trackers WHERE id=?").get(id) as Tracker | undefined; }

export function createLlm(ws: number, t: { name: string; brands: Brand[]; competitors: string[]; engines: Engine[]; location_code: number; language_code: string; terms: { term: string; tags: string[] }[]; model_name?: string; schedule_days?: number; tags?: string[] }) {
  const r = getDb().prepare("INSERT INTO llm_trackers (workspace_id, name, brands, competitors, engines, location_code, language_code, terms, model_name, schedule_days, tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(ws, t.name, JSON.stringify(t.brands), JSON.stringify(t.competitors), JSON.stringify(t.engines), t.location_code, t.language_code, JSON.stringify(t.terms), t.model_name ?? "gpt-4.1-mini", t.schedule_days ?? 0, JSON.stringify(t.tags ?? []));
  return Number(r.lastInsertRowid);
}
export function updateLlm(id: number, patch: Record<string, unknown>) {
  const allowed = ["name", "brands", "competitors", "engines", "location_code", "language_code", "terms", "model_name", "schedule_days", "tags"];
  const sets: string[] = []; const vals: unknown[] = [];
  for (const k of allowed) if (k in patch) { sets.push(`${k}=?`); vals.push(typeof patch[k] === "object" ? JSON.stringify(patch[k]) : patch[k]); }
  if (!sets.length) return; vals.push(id);
  getDb().prepare(`UPDATE llm_trackers SET ${sets.join(",")} WHERE id=?`).run(...vals);
}
export function deleteLlm(id: number) { const db = getDb(); db.prepare("DELETE FROM llm_results WHERE snapshot_id IN (SELECT id FROM llm_snapshots WHERE tracker_id=?)").run(id); db.prepare("DELETE FROM llm_snapshots WHERE tracker_id=?").run(id); db.prepare("DELETE FROM llm_trackers WHERE id=?").run(id); }

/* ---------------- engines ---------------- */
async function ask(engine: Engine, term: string, t: Tracker): Promise<{ answer: string; citations: Citation[]; model: string; cost: number; fanout?: string[] }> {
  const loc = { location_code: t.location_code, language_code: t.language_code };
  if (engine === "google_ai_overview") {
    const { result, cost } = await dfsOne("/v3/serp/google/organic/live/advanced", { keyword: term, ...loc, device: "desktop", depth: 10, load_async_ai_overview: true }, { tool: "llm-tracker", cacheSec: 0 });
    const items = (result?.items as Record<string, unknown>[]) ?? [];
    const ao = items.find((i) => i.type === "ai_overview");
    if (!ao) return { answer: "", citations: [], model: "google_ai_overview", cost };
    const refs: Citation[] = [];
    const collect = (arr?: Record<string, unknown>[] | null) => { for (const r of arr ?? []) if (r.url) refs.push({ url: String(r.url), domain: domainOf(String(r.url)), title: (r.title as string) ?? undefined }); };
    collect(ao.references as Record<string, unknown>[]);
    for (const sub of ((ao.items as Record<string, unknown>[]) ?? [])) collect(sub.references as Record<string, unknown>[]);
    return { answer: String(ao.markdown ?? ao.text ?? ((ao.items as Record<string, unknown>[]) ?? []).map((i) => i.text ?? "").join("\n")), citations: refs, model: "google_ai_overview", cost };
  }
  if (engine === "google_ai_mode") {
    const { result, cost } = await dfsOne("/v3/serp/google/ai_mode/live/advanced", { keyword: term, ...loc }, { tool: "llm-tracker", cacheSec: 0 });
    const items = (result?.items as Record<string, unknown>[]) ?? [];
    const refs: Citation[] = []; let text = "";
    for (const it of items) { text += String(it.markdown ?? it.text ?? "") + "\n"; for (const r of ((it.references as Record<string, unknown>[]) ?? [])) if (r.url) refs.push({ url: String(r.url), domain: domainOf(String(r.url)), title: (r.title as string) ?? undefined }); for (const sub of ((it.items as Record<string, unknown>[]) ?? [])) { text += String(sub.markdown ?? sub.text ?? "") + "\n"; for (const r of ((sub.references as Record<string, unknown>[]) ?? [])) if (r.url) refs.push({ url: String(r.url), domain: domainOf(String(r.url)), title: (r.title as string) ?? undefined }); } }
    return { answer: text.trim(), citations: refs, model: "google_ai_mode", cost };
  }
  const platform = engine === "chatgpt" || engine === "chatgpt_web" ? "chat_gpt" : engine;
  const defaults: Record<string, string> = { chat_gpt: t.model_name || "gpt-4.1-mini", gemini: "gemini-2.5-flash", perplexity: "sonar", claude: "claude-sonnet-4-5" };
  const task: Record<string, unknown> = { user_prompt: term.slice(0, 500), model_name: defaults[platform], max_output_tokens: 1024 };
  if (engine === "chatgpt_web") { task.web_search = true; task.force_web_search = true; }
  if (engine === "perplexity") task.web_search = true;
  const { result, cost } = await dfsOne(`/v3/ai_optimization/${platform}/llm_responses/live`, task, { tool: "llm-tracker", cacheSec: 0 });
  const items = (result?.items as Record<string, unknown>[]) ?? [];
  let answer = ""; const refs: Citation[] = [];
  const clean = (u: string) => u.replace(/[?&]utm_source=openai$/, "").replace(/\?utm_source=openai&/, "?");
  const addRef = (url: unknown, title?: unknown) => { if (!url) return; const u = clean(String(url)); if (!refs.some((r) => r.url === u)) refs.push({ url: u, domain: domainOf(u), title: (title as string) ?? undefined }); };
  for (const it of items) if (it.type === "message") for (const s of ((it.sections as Record<string, unknown>[]) ?? [])) { answer += String(s.text ?? "") + "\n"; for (const a of ((s.annotations as Record<string, unknown>[]) ?? [])) addRef(a.url, a.title); }
  const fanout: string[] = [...((result?.fan_out_queries as string[]) ?? []), ...items.flatMap((it) => (it.fan_out_queries as string[]) ?? [])];
  for (const sr of [...((result?.search_results as Record<string, unknown>[]) ?? []), ...items.flatMap((it) => (it.search_results as Record<string, unknown>[]) ?? [])]) addRef(sr.url, sr.title);
  return { answer: answer.trim(), citations: refs, model: String(result?.model_name ?? defaults[platform]), cost, fanout };
}

/* ---------------- extraction ---------------- */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function findMentions(answer: string, brands: { name: string; variants: string[] }[]): Mention[] {
  const out: Mention[] = [];
  for (const b of brands) {
    let first = Infinity, count = 0, snippet = "";
    for (const v of [b.name, ...b.variants].filter(Boolean)) {
      const re = new RegExp(`(?<![\\w])${esc(v)}(?![\\w])`, "gi");
      let m: RegExpExecArray | null;
      while ((m = re.exec(answer))) { count++; if (m.index < first) { first = m.index; snippet = answer.slice(Math.max(0, m.index - 120), m.index + v.length + 120).replace(/\s+/g, " "); } }
    }
    if (count) out.push({ brand: b.name, position: first, count, snippet });
  }
  out.sort((a, b) => a.position - b.position);
  return out.map((m, i) => ({ ...m, position: i + 1 }));
}

async function discoverBrands(answer: string, known: string[]): Promise<string[]> {
  if (!aiConfigured() || !answer) return [];
  try {
    const out = await aiComplete({ prompt: `List the brand, company or product names mentioned in this AI answer. Return JSON {"brands":["..."]} with distinct names, no generic words.\n\n${answer.slice(0, 6000)}`, json: true, maxTokens: 500, temperature: 0 });
    const jr = parseJsonLoose<{ brands?: string[] }>(out);
    return (jr.brands ?? []).map((b) => String(b).trim()).filter((b) => b && !known.some((k) => k.toLowerCase() === b.toLowerCase()));
  } catch { return []; }
}

async function sentimentOf(text: string, lang: string): Promise<number | null> {
  const key = getSetting("google_nlp_key");
  if (!key || !text) return null;
  try {
    const r = await fetch(`https://language.googleapis.com/v1/documents:analyzeSentiment?key=${key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: { type: "PLAIN_TEXT", content: text, language: lang.split("-")[0] }, encodingType: "UTF8" }) });
    const jr = await r.json();
    return typeof jr.documentSentiment?.score === "number" ? jr.documentSentiment.score : null;
  } catch { return null; }
}

/* ---------------- runs ---------------- */
export async function runLlm(id: number) {
  const db = getDb();
  const t = getLlm(id); if (!t) throw new Error("Tracker not found");
  if (db.prepare("SELECT id FROM llm_snapshots WHERE tracker_id=? AND status='running'").get(id)) throw new Error("A run is already in progress");
  const terms = j<{ term: string }[]>(t.terms, []).map((x) => x.term);
  const engines = j<Engine[]>(t.engines, []);
  const jobs = terms.flatMap((term) => engines.map((engine) => ({ term, engine })));
  if (!jobs.length) throw new Error("No search terms or engines");
  const sid = Number(db.prepare("INSERT INTO llm_snapshots (tracker_id, status, total) VALUES (?,?,?)").run(id, "running", jobs.length).lastInsertRowid);
  log("llm_tracker", id, `Run started: ${terms.length} terms × ${engines.length} engines`);
  (async () => {
    const brands = j<Brand[]>(t.brands, []);
    const competitors = new Set(j<string[]>(t.competitors, []));
    await pMap(jobs, async (jb) => {
      try {
        const r = await ask(jb.engine, jb.term, t);
        const discovered = await discoverBrands(r.answer, [...brands.map((b) => b.name), ...competitors]);
        for (const d of discovered) competitors.add(d);
        const all = [...brands, ...Array.from(competitors).map((c) => ({ name: c, variants: [] as string[] }))];
        const mentions = findMentions(r.answer, all);
        for (const m of mentions) if (brands.some((b) => b.name === m.brand)) m.sentiment = await sentimentOf(m.snippet, t.language_code);
        const mine = mentions.filter((m) => brands.some((b) => b.name === m.brand));
        const sentiment = mine.length && mine.some((m) => m.sentiment != null) ? mine.filter((m) => m.sentiment != null).reduce((s, m) => s + (m.sentiment ?? 0), 0) / mine.filter((m) => m.sentiment != null).length : null;
        db.prepare("INSERT INTO llm_results (snapshot_id, term, engine, answer, mentions, citations, sentiment, model) VALUES (?,?,?,?,?,?,?,?)").run(sid, jb.term, jb.engine, r.answer, JSON.stringify(mentions), JSON.stringify(r.citations), sentiment, r.model);
        db.prepare("UPDATE llm_snapshots SET done=done+1, cost=cost+? WHERE id=?").run(r.cost, sid);
      } catch (e) {
        db.prepare("INSERT INTO llm_results (snapshot_id, term, engine, error) VALUES (?,?,?,?)").run(sid, jb.term, jb.engine, (e as Error).message);
        db.prepare("UPDATE llm_snapshots SET done=done+1 WHERE id=?").run(sid);
        log("llm_tracker", id, `${jb.engine} · ${jb.term}: ${(e as Error).message}`, "error");
      }
    }, 4);
    updateLlm(id, { competitors: Array.from(competitors) });
    db.prepare("UPDATE llm_snapshots SET status='done' WHERE id=?").run(sid);
    db.prepare("UPDATE llm_trackers SET last_run_at=? WHERE id=?").run(nowIso(), id);
    log("llm_tracker", id, `Snapshot #${sid} finished`);
    try { (await import("./automations")).fireTrigger("llm_tracker_done", id, { snapshotId: sid }); } catch {}
  })().catch((e) => log("llm_tracker", id, String(e), "error"));
  return sid;
}
export async function runScheduled(id: number) { try { await runLlm(id); } catch (e) { log("llm_tracker", id, `Scheduled run skipped: ${(e as Error).message}`, "warn"); } }

/** Re-apply brand matching to stored answers without querying engines again. */
export function rematch(id: number) {
  const db = getDb();
  const t = getLlm(id)!;
  const brands = j<Brand[]>(t.brands, []);
  const all = [...brands, ...j<string[]>(t.competitors, []).map((c) => ({ name: c, variants: [] as string[] }))];
  const rows = db.prepare("SELECT r.id, r.answer FROM llm_results r JOIN llm_snapshots s ON s.id=r.snapshot_id WHERE s.tracker_id=? AND r.answer IS NOT NULL").all(id) as { id: number; answer: string }[];
  for (const r of rows) db.prepare("UPDATE llm_results SET mentions=? WHERE id=?").run(JSON.stringify(findMentions(r.answer, all)), r.id);
  return rows.length;
}

/* ---------------- analysis ---------------- */
export function llmOverview(id: number) {
  const db = getDb();
  const t = getLlm(id)!;
  const brands = j<Brand[]>(t.brands, []);
  const main = brands.find((b) => b.main)?.name ?? brands[0]?.name ?? "";
  const myNames = new Set(brands.map((b) => b.name));
  const snaps = db.prepare("SELECT * FROM llm_snapshots WHERE tracker_id=? ORDER BY created_at").all(id) as { id: number; created_at: string; status: string; cost: number; done: number; total: number }[];
  const terms = j<{ term: string; tags: string[] }[]>(t.terms, []);
  const engines = j<Engine[]>(t.engines, []);
  type R = { id: number; snapshot_id: number; term: string; engine: string; answer: string | null; mentions: string; citations: string; sentiment: number | null; model: string | null; error: string | null };
  const resultsOf = (sid: number) => db.prepare("SELECT * FROM llm_results WHERE snapshot_id=?").all(sid) as R[];
  const brandStats = (rs: R[]) => {
    const m = new Map<string, { brand: string; mentions: number; posSum: number; top3: number; queries: Set<string>; sentSum: number; sentN: number; citations: number }>();
    for (const r of rs) { const ms = j<Mention[]>(r.mentions, []); const cits = j<Citation[]>(r.citations, []); for (const x of ms) { const b = m.get(x.brand) ?? { brand: x.brand, mentions: 0, posSum: 0, top3: 0, queries: new Set(), sentSum: 0, sentN: 0, citations: 0 }; b.mentions++; b.posSum += x.position; if (x.position <= 3) b.top3++; b.queries.add(r.term); if (x.sentiment != null) { b.sentSum += x.sentiment; b.sentN++; } const site = brands.find((bb) => bb.name === x.brand)?.website; if (site) b.citations += cits.filter((c) => c.domain === domainOf(site) || c.domain.endsWith("." + domainOf(site))).length; m.set(x.brand, b); } }
    const total = rs.filter((r) => r.answer != null).length || 1;
    return Array.from(m.values()).map((b) => ({ brand: b.brand, is_me: myNames.has(b.brand), visibility: Number(((b.mentions / total) * 100).toFixed(1)), top3_visibility: Number(((b.top3 / total) * 100).toFixed(1)), avg_position: Number((b.posSum / b.mentions).toFixed(2)), mentions: b.mentions, detection_rate: Number(((b.queries.size / (terms.length || 1)) * 100).toFixed(1)), sentiment: b.sentN ? Math.round(((b.sentSum / b.sentN) + 1) * 50) : null, citations: b.citations })).sort((a, b) => b.visibility - a.visibility);
  };
  const done = snaps.filter((s) => s.status === "done");
  const series = done.map((s) => { const st = brandStats(resultsOf(s.id)); return { date: s.created_at.slice(0, 10), snapshot_id: s.id, brands: Object.fromEntries(st.map((b) => [b.brand, b])) }; });
  const last = done[done.length - 1];
  const lastRs = last ? resultsOf(last.id) : [];
  const stats = brandStats(lastRs);
  const me = stats.find((s) => s.brand === main);
  const termRows = terms.map((tt) => { const rs = lastRs.filter((r) => r.term === tt.term); const perEngine: Record<string, number | null> = {}; let posSum = 0, posN = 0, vis = 0, cits = 0; for (const r of rs) { const ms = j<Mention[]>(r.mentions, []); const mine = ms.filter((m) => myNames.has(m.brand)).sort((a, b) => a.position - b.position)[0]; perEngine[r.engine] = mine?.position ?? (r.answer != null ? 0 : null); if (mine) { posSum += mine.position; posN++; vis++; } cits += j<Citation[]>(r.citations, []).length; } return { ...tt, avg_position: posN ? Number((posSum / posN).toFixed(2)) : null, visibility: rs.length ? Number(((vis / rs.length) * 100).toFixed(0)) : null, citations: cits, perEngine, sentiment: rs.filter((r) => r.sentiment != null).length ? Math.round((rs.filter((r) => r.sentiment != null).reduce((s, r) => s + (r.sentiment ?? 0), 0) / rs.filter((r) => r.sentiment != null).length + 1) * 50) : null }; });
  const cit = new Map<string, { url: string; domain: string; title?: string; count: number; terms: Set<string>; engines: Set<string>; brands: Set<string> }>();
  for (const r of lastRs) for (const c of j<Citation[]>(r.citations, [])) { const x = cit.get(c.url) ?? { ...c, count: 0, terms: new Set(), engines: new Set(), brands: new Set() }; x.count++; x.terms.add(r.term); x.engines.add(r.engine); for (const m of j<Mention[]>(r.mentions, [])) x.brands.add(m.brand); cit.set(c.url, x); }
  const citations = Array.from(cit.values()).map((c) => ({ ...c, terms: Array.from(c.terms), engines: Array.from(c.engines), brands: Array.from(c.brands) })).sort((a, b) => b.count - a.count);
  const domains = new Map<string, number>(); for (const c of citations) domains.set(c.domain, (domains.get(c.domain) ?? 0) + c.count);
  return { tracker: { ...t, brands, competitors: j(t.competitors, []), engines, terms, tags: j(t.tags, []) }, main, snapshots: snaps, series, stats, me, termRows, citations, domains: Array.from(domains).map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count), responses: lastRs.map((r) => ({ ...r, mentions: j(r.mentions, []), citations: j(r.citations, []) })), running: db.prepare("SELECT * FROM llm_snapshots WHERE tracker_id=? AND status='running' ORDER BY id DESC LIMIT 1").get(id) ?? null, logs: db.prepare("SELECT * FROM run_logs WHERE owner_type='llm_tracker' AND owner_id=? ORDER BY id DESC LIMIT 50").all(id) };
}
