import { handler } from "@/lib/api";
import { getShare, checkPassword } from "@/lib/tools/share";
import { getSetting } from "@/lib/settings";
export const GET = handler(async (req, { params }) => {
  const s = getShare(params.token); if (!s) throw new Error("Report not found");
  const pw = new URL(req.url).searchParams.get("pw") ?? undefined;
  if (!checkPassword(s, pw)) return Response.json({ locked: true, title: s.title }, { status: 401 });
  const brand = { name: getSetting("brand_name", "SERP Whale"), logo: s.logo ?? getSetting("brand_logo") };
  if (s.owner_type === "rank_tracker") { const { overview } = await import("@/lib/tools/rank-tracker"); const o = overview(s.owner_id); return { type: s.owner_type, title: s.title ?? o.tracker.name, brand, data: { tracker: { name: o.tracker.name, domain: o.tracker.domain, location_name: o.tracker.location_name, device: o.tracker.device }, series: o.series, distribution: o.distribution, rows: o.rows.map((r) => ({ keyword: r.keyword, position: r.position, prev_position: r.prev_position, diff: r.diff, start_position: r.start_position, url: r.url, volume: r.volume, history: r.history })) } }; }
  if (s.owner_type === "gmb_tracker") { const { gmbOverview, snapshotGrid } = await import("@/lib/tools/gmb-tracker"); const o = gmbOverview(s.owner_id); const grids = o.last ? Object.fromEntries(o.tracker.keywords.map((k) => [k.keyword, snapshotGrid(o.last!.id, k.keyword).map((g) => ({ point_index: g.point_index, lat: g.lat, lng: g.lng, rank: g.rank }))])) : {}; return { type: s.owner_type, title: s.title ?? o.tracker.name, brand, data: { tracker: { name: o.tracker.name, business_name: o.tracker.business_name, lat: o.tracker.lat, lng: o.tracker.lng, grid: o.tracker.grid, keywords: o.tracker.keywords }, snapshots: o.snapshots.filter((x) => x.status === "done"), last: o.last, perKeyword: o.perKeyword, grids } }; }
  if (s.owner_type === "llm_tracker") { const { llmOverview } = await import("@/lib/tools/llm-tracker"); const o = llmOverview(s.owner_id); return { type: s.owner_type, title: s.title ?? o.tracker.name, brand, data: { main: o.main, me: o.me, stats: o.stats, series: o.series, termRows: o.termRows, domains: o.domains.slice(0, 20) } }; }
  if (s.owner_type === "ai_visibility") { const { summarize } = await import("@/lib/tools/ai-visibility"); const { getReport } = await import("@/lib/reports"); const r = getReport(s.owner_id)!; return { type: s.owner_type, title: s.title ?? r.name, brand, data: { config: JSON.parse(r.config), summary: summarize(s.owner_id) } }; }
  throw new Error("Unsupported report type");
});
