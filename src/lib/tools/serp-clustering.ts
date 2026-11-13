import { createReport, runJob, addItems, getItems, upsertItem, updateReport, getReport, appendLog, addCost, deleteItems } from "../reports";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { fetchSerp, normalizeSerp, resolveGoogleUrls } from "../serp";
import { clusterSerps, distribute, type Algo } from "../cluster";
import { taskPost, registerTaskHandler, type StoredTask } from "../dataforseo";
import { j } from "../db";
import { pMap, matchesDomain } from "../util";
import { getSetting } from "../settings";

export type KwIn = { keyword: string; volume?: number | null; cpc?: number | null; intent?: string | null };
export type ClusterConfig = { name?: string; keywords: KwIn[]; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; threshold: number; algo: Algo; strategy: "volume" | "cpc"; mode: "live" | "queue"; priority: 1 | 2; check_metrics: boolean; source?: MetricsSource; reuse_days: number; twins: boolean; method: "dfs" | "own_ip" | "proxies"; target_domain?: string };

export type SerpRow = { keyword: string; urls: string[]; items: { position: number; url: string; domain: string; title: string | null }[]; reused_from?: string | null };
export type KwRow = KwIn & { kd?: number | null; trend?: unknown };

function twinKey(k: string) { return k.toLowerCase().split(/\s+/).filter(Boolean).sort().join(" "); }

export function startSerpClustering(ws: number, c: ClusterConfig) {
  const seen = new Set<string>();
  c.keywords = c.keywords.filter((k) => { const kw = k.keyword.trim().toLowerCase(); if (!kw || seen.has(kw)) return false; seen.add(kw); k.keyword = kw; return true; });
  const id = createReport(ws, "serp-clustering", c.name || `${c.keywords.length} keywords · SERP clustering`, c, c.keywords.length);
  runJob(id, async (ctx) => {
    // 1. metrics
    const kwRows: KwRow[] = c.keywords.map((k) => ({ ...k }));
    if (c.check_metrics) {
      const src = c.source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
      const need = kwRows.filter((k) => k.volume == null).map((k) => k.keyword);
      if (need.length) {
        const { map, cost } = await fetchKeywordMetrics(need, src, { location_code: c.location_code, language_code: c.language_code, tool: "serp-clustering" });
        ctx.cost(cost);
        for (const k of kwRows) { const m = map.get(k.keyword); if (m) { k.volume = k.volume ?? m.volume; k.cpc = k.cpc ?? m.cpc; k.intent = k.intent ?? m.intent; k.kd = m.kd; k.trend = m.trend; } }
        ctx.log(`Metrics for ${need.length} keywords, cost $${cost.toFixed(4)}`);
      }
    }
    addItems(id, "kw", kwRows.map((k) => ({ key: k.keyword, data: k as Record<string, unknown> })));
    // 2. SERPs — twins reuse one SERP
    const twinMap = new Map<string, string>();
    const toScrape: string[] = [];
    for (const k of kwRows) {
      const tk = c.twins ? twinKey(k.keyword) : k.keyword;
      if (twinMap.has(tk)) { upsertItem(id, "serp", k.keyword, { keyword: k.keyword, urls: [], items: [], reused_from: twinMap.get(tk) }); continue; }
      twinMap.set(tk, k.keyword);
      toScrape.push(k.keyword);
    }
    ctx.log(`${toScrape.length} SERPs to fetch (${kwRows.length - toScrape.length} reused for word-order twins)`);
    const cacheSec = Math.max(0, c.reuse_days) * 86400;
    if (c.mode === "queue" && c.method === "dfs") {
      const tasks = toScrape.map((kw) => ({ keyword: kw, location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 10, priority: c.priority, tag: String(id) }));
      const ids = await taskPost("organic_serp", tasks, { tool: "serp-clustering", ownerType: "serp-clustering", ownerId: id });
      const rejected = ids.filter((x) => !x).length;
      ctx.log(`Posted ${ids.length - rejected} tasks to the ${c.priority === 2 ? "high" : "standard"} queue${rejected ? `, ${rejected} rejected` : ""}. Results are imported by the Task Monitor; clustering runs automatically when all arrive.`);
      updateReport(id, { status: "running", progress: 0, total: toScrape.length });
      // Job ends here; the task handler finishes the report.
      throw new QueueHandoff();
    }
    let done = 0;
    await pMap(toScrape, async (kw) => {
      if (ctx.cancelled()) return;
      try {
        const s = await fetchSerp(kw, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 10, method: c.method, tool: "serp-clustering", cacheSec: cacheSec || undefined });
        ctx.cost(s.cost);
        upsertItem(id, "serp", kw, { keyword: kw, urls: s.organic.map((o) => o.url).filter(Boolean), items: s.organic.slice(0, 10).map((o) => ({ position: o.position, url: o.url, domain: o.domain, title: o.title })) });
      } catch (e) { ctx.log(`${kw}: ${(e as Error).message}`); upsertItem(id, "serp", kw, { keyword: kw, urls: [], items: [], error: (e as Error).message }); }
      done++; if (done % 10 === 0) ctx.progress(done);
    }, c.method === "dfs" ? 8 : 1);
    ctx.progress(done);
    return recluster(id);
  });
  return id;
}

class QueueHandoff extends Error { constructor() { super("__queue__"); } }

// Finish the job silently when handed off to the queue.
const origRunJob = runJob;
void origRunJob;

export function recluster(id: number, override?: Partial<Pick<ClusterConfig, "threshold" | "algo" | "strategy" | "target_domain">>): Record<string, unknown> {
  const report = getReport(id)!;
  const c = { ...j<ClusterConfig>(report.config, {} as ClusterConfig), ...override };
  if (override) updateReport(id, { config: c as unknown as Record<string, unknown> });
  const kws = getItems<KwRow>(id, "kw");
  const serpItems = getItems<SerpRow>(id, "serp");
  const serps = new Map<string, string[]>();
  const byKw = new Map<string, SerpRow>();
  for (const s of serpItems) byKw.set(s.keyword, s);
  for (const s of serpItems) serps.set(s.keyword, s.reused_from ? (byKw.get(s.reused_from)?.urls ?? []) : s.urls);
  const order = kws.slice().sort((a, b) => (c.strategy === "cpc" ? (b.cpc ?? 0) - (a.cpc ?? 0) : (b.volume ?? 0) - (a.volume ?? 0))).map((k) => k.keyword);
  const { clusters, unclustered } = clusterSerps(order, serps, c.threshold ?? 4, c.algo ?? "default");
  deleteItems(id, "cluster");
  const kwMap = new Map(kws.map((k) => [k.keyword, k]));
  const rankOf = (kw: string) => { if (!c.target_domain) return null; const s = byKw.get(kw); const items = s?.reused_from ? byKw.get(s.reused_from)?.items : s?.items; const hit = (items ?? []).find((i) => matchesDomain(i.url, c.target_domain!)); return hit ? { position: hit.position, url: hit.url } : null; };
  const rows = clusters.map((cl, i) => {
    const members = cl.keywords.map((k, idx) => ({ keyword: k, intersections: cl.intersections[idx], volume: kwMap.get(k)?.volume ?? null, cpc: kwMap.get(k)?.cpc ?? null, intent: kwMap.get(k)?.intent ?? null, reused: !!byKw.get(k)?.reused_from, rank: rankOf(k) }));
    const ranks = members.map((m) => m.rank?.position).filter((x): x is number => typeof x === "number");
    return { key: String(i), data: { id: i, primary: cl.primary, size: members.length, volume: members.reduce((s, m) => s + (m.volume ?? 0), 0), members, ranked: ranks.length, avg_rank: ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : null, best_rank: ranks.length ? Math.min(...ranks) : null, ranked_urls: Array.from(new Set(members.map((m) => m.rank?.url).filter(Boolean))) } };
  });
  addItems(id, "cluster", rows);
  deleteItems(id, "unclustered");
  addItems(id, "unclustered", unclustered.map((k) => ({ key: k, data: { keyword: k, volume: kwMap.get(k)?.volume ?? null, cpc: kwMap.get(k)?.cpc ?? null, rank: rankOf(k) } })));
  const summary = { clusters: clusters.length, clustered: clusters.reduce((s, cl) => s + cl.keywords.length, 0), unclustered: unclustered.length, threshold: c.threshold, algo: c.algo };
  updateReport(id, { summary, status: "done" });
  return summary;
}

export async function addKeywordsAndDistribute(id: number, newKws: KwIn[]) {
  const report = getReport(id)!;
  const c = j<ClusterConfig>(report.config, {} as ClusterConfig);
  const existing = new Set(getItems<KwRow>(id, "kw").map((k) => k.keyword));
  const fresh = newKws.map((k) => ({ ...k, keyword: k.keyword.trim().toLowerCase() })).filter((k) => k.keyword && !existing.has(k.keyword));
  if (!fresh.length) return { added: 0 };
  const runN = (Number((j<Record<string, unknown>>(report.summary, {}).runs ?? 1)) || 1) + 1;
  addItems(id, "kw", fresh.map((k) => ({ key: k.keyword, data: { ...k, run: runN, isNew: true } })));
  let cost = 0;
  await pMap(fresh, async (k) => {
    try {
      const s = await fetchSerp(k.keyword, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 10, method: c.method, tool: "serp-clustering", cacheSec: c.reuse_days ? c.reuse_days * 86400 : undefined });
      cost += s.cost;
      upsertItem(id, "serp", k.keyword, { keyword: k.keyword, urls: s.organic.map((o) => o.url).filter(Boolean), items: s.organic.slice(0, 10).map((o) => ({ position: o.position, url: o.url, domain: o.domain, title: o.title })) });
    } catch (e) { appendLog(id, `${k.keyword}: ${(e as Error).message}`); }
  }, 8);
  addCost(id, cost);
  const serps = new Map<string, string[]>();
  for (const s of getItems<SerpRow>(id, "serp")) serps.set(s.keyword, s.urls);
  const clusters = getItems<{ id: number; primary: string; members: { keyword: string; intersections: number }[] }>(id, "cluster").map((cl) => ({ primary: cl.primary, keywords: cl.members.map((m) => m.keyword), intersections: cl.members.map((m) => m.intersections) }));
  const { unclustered } = distribute(clusters, fresh.map((k) => k.keyword), serps, c.threshold);
  const kwMap = new Map(getItems<KwRow>(id, "kw").map((k) => [k.keyword, k]));
  deleteItems(id, "cluster");
  addItems(id, "cluster", clusters.map((cl, i) => ({ key: String(i), data: { id: i, primary: cl.primary, size: cl.keywords.length, volume: cl.keywords.reduce((s, k) => s + (kwMap.get(k)?.volume ?? 0), 0), members: cl.keywords.map((k, idx) => ({ keyword: k, intersections: cl.intersections[idx], volume: kwMap.get(k)?.volume ?? null, cpc: kwMap.get(k)?.cpc ?? null, intent: kwMap.get(k)?.intent ?? null, isNew: (kwMap.get(k) as { isNew?: boolean })?.isNew ?? false, run: (kwMap.get(k) as { run?: number })?.run ?? 1 })) } })));
  const prevUn = getItems<{ keyword: string }>(id, "unclustered").map((u) => u.keyword);
  deleteItems(id, "unclustered");
  addItems(id, "unclustered", [...prevUn, ...unclustered].map((k) => ({ key: k, data: { keyword: k, volume: kwMap.get(k)?.volume ?? null } })));
  updateReport(id, { summary: { ...j(report.summary, {}), runs: runN, clusters: clusters.length, unclustered: prevUn.length + unclustered.length }, total: kwMap.size, progress: kwMap.size });
  return { added: fresh.length, cost };
}

// Queue-mode import handler
registerTaskHandler("serp-clustering", async (task: StoredTask, result) => {
  const id = task.owner_id!;
  const report = getReport(id);
  if (!report) return;
  if (result) {
    const s = await resolveGoogleUrls(normalizeSerp(result, task.cost));
    upsertItem(id, "serp", task.keyword!, { keyword: task.keyword, urls: s.organic.map((o) => o.url).filter(Boolean), items: s.organic.slice(0, 10).map((o) => ({ position: o.position, url: o.url, domain: o.domain, title: o.title })) });
    addCost(id, task.cost);
  } else {
    upsertItem(id, "serp", task.keyword!, { keyword: task.keyword, urls: [], items: [], error: task.error ?? task.state });
  }
  const done = getItems(id, "serp").filter((s) => !(s as { reused_from?: string }).reused_from).length;
  updateReport(id, { progress: done });
  const { getDb } = await import("../db");
  const pending = (getDb().prepare("SELECT COUNT(*) c FROM dfs_tasks WHERE owner_type='serp-clustering' AND owner_id=? AND state IN ('waiting','needs_confirmation','ready','importing') AND id <> ?").get(id, task.id) as { c: number }).c;
  if (pending === 0) { appendLog(id, "All SERPs arrived; clustering."); recluster(id); }
});

export { QueueHandoff };
