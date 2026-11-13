import { handler, body } from "@/lib/api";
import { backlinksSummary, backlinksList, referringDomains, anchors, domainPages, backlinkCompetitors, type Filter } from "@/lib/tools/competitors";

export const POST = handler(async (req) => {
  const b = await body<{ target: string; section: string; filters?: Filter[]; order_by?: string[]; limit?: number; offset?: number; mode?: "as_is" | "one_per_domain" | "one_per_anchor"; include_subdomains?: boolean; status?: "live" | "lost" | "all" }>(req);
  if (!b.target) throw new Error("Target required");
  switch (b.section) {
    case "summary": return backlinksSummary(b.target, b.include_subdomains ?? true);
    case "backlinks": return backlinksList(b.target, b);
    case "referring_domains": return referringDomains(b.target, b);
    case "anchors": return anchors(b.target, b.limit);
    case "pages": return domainPages(b.target, b.limit);
    case "competitors": return backlinkCompetitors(b.target, b.limit);
  }
  throw new Error("Unknown section");
});
