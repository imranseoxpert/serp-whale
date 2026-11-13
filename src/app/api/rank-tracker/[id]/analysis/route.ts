import { handler } from "@/lib/api";
import { pagesReport, competitorsDiscovery, fluctuation, insights } from "@/lib/tools/rank-tracker";
export const GET = handler(async (req, { params }) => {
  const u = new URL(req.url);
  const id = Number(params.id);
  switch (u.searchParams.get("view")) {
    case "pages": return pagesReport(id);
    case "competitors": return competitorsDiscovery(id, { snapshotId: Number(u.searchParams.get("snapshot")) || undefined, depth: Number(u.searchParams.get("depth")) || 20, ignore: (u.searchParams.get("ignore") ?? "").split(",").filter(Boolean) });
    case "fluctuation": return fluctuation(id);
    case "insights": return insights(id, Number(u.searchParams.get("window")) || 14);
  }
  throw new Error("Unknown view");
});
