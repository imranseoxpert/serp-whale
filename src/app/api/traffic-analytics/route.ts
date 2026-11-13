import { handler, body, num } from "@/lib/api";
import { trafficOverview, rankedKeywords, relevantPages, competitorsDomain, subdomains } from "@/lib/tools/competitors";

export const POST = handler(async (req) => {
  const b = await body<{ target: string; section: string; location_code: number; language_code: string; limit?: number; offset?: number; filters?: unknown[]; order_by?: string[]; item_types?: string[] }>(req);
  if (!b.target) throw new Error("Target domain required");
  const loc = { location_code: num(b.location_code, 2840), language_code: b.language_code || "en" };
  switch (b.section) {
    case "overview": return trafficOverview(b.target, loc);
    case "keywords": return rankedKeywords(b.target, loc, { limit: b.limit, offset: b.offset, filters: b.filters, order_by: b.order_by, item_types: b.item_types });
    case "pages": return relevantPages(b.target, loc);
    case "competitors": return competitorsDomain(b.target, loc);
    case "subdomains": return subdomains(b.target, loc);
  }
  throw new Error("Unknown section");
});
