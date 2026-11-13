import { handler, body, num } from "@/lib/api";
import { startSerpClustering, type ClusterConfig, type KwIn } from "@/lib/tools/serp-clustering";

export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<ClusterConfig, "keywords"> & { keywords: KwIn[] }>(req);
  if (!b.keywords?.length) throw new Error("No keywords");
  return { id: startSerpClustering(ws, { ...b, location_code: num(b.location_code, 2840), threshold: Math.min(7, Math.max(3, num(b.threshold, 4))), algo: b.algo ?? "default", strategy: b.strategy ?? "volume", mode: b.mode ?? "live", priority: (num(b.priority, 1) as 1 | 2), reuse_days: num(b.reuse_days, 30), device: b.device ?? "desktop", method: b.method ?? "dfs" }) };
});
