import { createReport, runJob, addItems, deleteItems, getItems, updateReport, getReport } from "../reports";
import { embed } from "../ai";
import { clusterVectors } from "../cluster";
import { getDb, j } from "../db";
import { fetchKeywordMetrics, type MetricsSource } from "../keyword-metrics";
import { getSetting } from "../settings";

export type SemConfig = { name?: string; keywords: { keyword: string; volume?: number | null }[]; threshold: number; model?: string; check_metrics?: boolean; location_code?: number; language_code?: string; source?: MetricsSource };

/** Get or compute embeddings, persisted in the embeddings table (namespace "keywords"). */
export async function embedCached(ws: number, texts: string[], model?: string): Promise<Map<string, number[]>> {
  const db = getDb();
  const out = new Map<string, number[]>();
  const m = model || getSetting("embedding_model", "openai:text-embedding-3-small");
  const missing: string[] = [];
  for (const t of texts) {
    const row = db.prepare("SELECT vector FROM embeddings WHERE workspace_id=? AND namespace='keywords' AND text=? AND model=?").get(ws, t, m) as { vector: Buffer } | undefined;
    if (row) out.set(t, Array.from(new Float32Array(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength / 4)));
    else missing.push(t);
  }
  if (missing.length) {
    const { vectors } = await embed(missing, m);
    const ins = db.prepare("INSERT OR REPLACE INTO embeddings (workspace_id, namespace, text, vector, model) VALUES (?,?,?,?,?)");
    const tx = db.transaction(() => { missing.forEach((t, i) => { ins.run(ws, "keywords", t, Buffer.from(new Float32Array(vectors[i]).buffer), m); out.set(t, vectors[i]); }); });
    tx();
  }
  return out;
}

export function startSemantic(ws: number, c: SemConfig) {
  const seen = new Set<string>();
  c.keywords = c.keywords.filter((k) => { const kw = k.keyword.trim().toLowerCase(); if (!kw || seen.has(kw)) return false; seen.add(kw); k.keyword = kw; return true; });
  const id = createReport(ws, "semantic-clustering", c.name || `${c.keywords.length} keywords · semantic`, c, c.keywords.length);
  runJob(id, async (ctx) => {
    const kws = c.keywords.map((k) => ({ ...k }));
    if (c.check_metrics) {
      const src = c.source ?? (getSetting("dfs_default_metrics_source", "labs") as MetricsSource);
      const { map, cost } = await fetchKeywordMetrics(kws.map((k) => k.keyword), src, { location_code: c.location_code ?? 2840, language_code: c.language_code ?? "en", tool: "semantic-clustering" });
      ctx.cost(cost);
      for (const k of kws) k.volume = k.volume ?? map.get(k.keyword)?.volume ?? null;
    }
    addItems(id, "kw", kws.map((k) => ({ key: k.keyword, data: k })));
    ctx.log(`Embedding ${kws.length} keywords with ${c.model || getSetting("embedding_model", "openai:text-embedding-3-small")}`);
    const vecs = await embedCached(ws, kws.map((k) => k.keyword), c.model);
    ctx.progress(kws.length);
    return reclusterSemantic(id, c.threshold);
  });
  return id;
}

export async function reclusterSemantic(id: number, threshold?: number) {
  const report = getReport(id)!;
  const c = j<SemConfig>(report.config, {} as SemConfig);
  if (threshold !== undefined) { c.threshold = threshold; updateReport(id, { config: c as unknown as Record<string, unknown> }); }
  const kws = getItems<{ keyword: string; volume: number | null }>(id, "kw").sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
  const vecs = await embedCached(report.workspace_id, kws.map((k) => k.keyword), c.model);
  const clusters = clusterVectors(kws.map((k) => ({ key: k.keyword, vec: vecs.get(k.keyword) ?? [] })).filter((x) => x.vec.length), c.threshold ?? 0.8);
  const vol = new Map(kws.map((k) => [k.keyword, k.volume ?? 0]));
  deleteItems(id, "cluster");
  addItems(id, "cluster", clusters.map((cl, i) => ({ key: String(i), data: { id: i, primary: cl.leader, size: cl.members.length, volume: cl.members.reduce((s, m) => s + (vol.get(m.key) ?? 0), 0), members: cl.members.map((m) => ({ keyword: m.key, similarity: Number(m.sim.toFixed(3)), volume: vol.get(m.key) ?? null })) } })));
  const summary = { clusters: clusters.length, singletons: clusters.filter((c) => c.members.length === 1).length, threshold: c.threshold };
  updateReport(id, { summary, status: "done" });
  return summary;
}
