import { normUrl } from "./util";
/** SERP-overlap clustering. `serps` maps keyword → ordered list of result URLs (top 10 typically). */
export type Algo = "default" | "strict" | "balanced";
export type Cluster = { primary: string; keywords: string[]; intersections: number[] };

function shared(a: Set<string>, b: Set<string>) {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
}

export function clusterSerps(order: string[], serps: Map<string, string[]>, threshold: number, algo: Algo, topN = 10): { clusters: Cluster[]; unclustered: string[] } {
  const sets = new Map<string, Set<string>>();
  for (const k of order) sets.set(k, new Set((serps.get(k) ?? []).slice(0, topN).map(normUrl)));
  const used = new Set<string>();
  const clusters: Cluster[] = [];
  const unclustered: string[] = [];
  const ratioFor = (size: number) => (size <= 5 ? 1 : size <= 10 ? 0.8 : 0.6);
  for (const primary of order) {
    if (used.has(primary)) continue;
    const ps = sets.get(primary)!;
    if (ps.size === 0) { unclustered.push(primary); used.add(primary); continue; }
    const members = [primary];
    const inter = [ps.size];
    used.add(primary);
    for (const k of order) {
      if (used.has(k)) continue;
      const ks = sets.get(k)!;
      if (ks.size === 0) continue;
      const sp = shared(ps, ks);
      if (sp < threshold) continue;
      if (algo === "default") { members.push(k); inter.push(sp); used.add(k); continue; }
      // strict / balanced: compare with every existing member
      let ok = 0;
      for (const m of members) if (shared(sets.get(m)!, ks) >= threshold) ok++;
      const need = algo === "strict" ? members.length : Math.ceil(ratioFor(members.length + 1) * members.length);
      if (ok >= need) { members.push(k); inter.push(sp); used.add(k); }
    }
    if (members.length === 1) unclustered.push(primary);
    else clusters.push({ primary, keywords: members, intersections: inter });
  }
  for (const k of unclustered) used.delete(k);
  return { clusters, unclustered };
}

/** Add new keywords to existing clusters without rebuilding. */
export function distribute(clusters: Cluster[], newKeywords: string[], serps: Map<string, string[]>, threshold: number, topN = 10): { clusters: Cluster[]; unclustered: string[] } {
  const primSets = clusters.map((c) => new Set((serps.get(c.primary) ?? []).slice(0, topN).map(normUrl)));
  const unclustered: string[] = [];
  for (const k of newKeywords) {
    const ks = new Set((serps.get(k) ?? []).slice(0, topN).map(normUrl));
    let best = -1, bestN = 0;
    primSets.forEach((ps, i) => { const n = shared(ps, ks); if (n >= threshold && n > bestN) { best = i; bestN = n; } });
    if (best >= 0) { clusters[best].keywords.push(k); clusters[best].intersections.push(bestN); } else unclustered.push(k);
  }
  return { clusters, unclustered };
}

/** Greedy leader clustering on embeddings (cosine). Items should be sorted by importance (volume desc). */
export function clusterVectors(items: { key: string; vec: number[] }[], threshold: number): { leader: string; members: { key: string; sim: number }[] }[] {
  const norm = (v: number[]) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1; return v.map((x) => x / n); };
  const vecs = items.map((i) => norm(i.vec));
  const clusters: { leader: string; centroid: number[]; count: number; members: { key: string; sim: number }[] }[] = [];
  for (let i = 0; i < items.length; i++) {
    let best = -1, bestSim = -1;
    for (let c = 0; c < clusters.length; c++) {
      const cen = clusters[c].centroid;
      let dot = 0;
      for (let d = 0; d < cen.length; d++) dot += cen[d] * vecs[i][d];
      const sim = dot / (Math.sqrt(cen.reduce((s, x) => s + x * x, 0)) || 1);
      if (sim > bestSim) { bestSim = sim; best = c; }
    }
    if (best >= 0 && bestSim >= threshold) {
      const cl = clusters[best];
      cl.members.push({ key: items[i].key, sim: bestSim });
      for (let d = 0; d < cl.centroid.length; d++) cl.centroid[d] = (cl.centroid[d] * cl.count + vecs[i][d]) / (cl.count + 1);
      cl.count++;
    } else clusters.push({ leader: items[i].key, centroid: vecs[i].slice(), count: 1, members: [{ key: items[i].key, sim: 1 }] });
  }
  return clusters.map((c) => ({ leader: c.leader, members: c.members }));
}
