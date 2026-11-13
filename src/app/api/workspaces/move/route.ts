import { handler, body } from "@/lib/api";
import { getDb } from "@/lib/db";

const ALLOWED = new Set(["reports", "rank_trackers", "gmb_trackers", "llm_trackers", "keyword_lists", "gsc_properties", "review_fetchers", "automations", "seo_tests", "gsc_trackers", "ga4_properties", "gmb_groups"]);

export const POST = handler(async (req) => {
  const b = await body<{ table: string; ids: number[]; to: number }>(req);
  if (!ALLOWED.has(b.table)) throw new Error("Unsupported table");
  const st = getDb().prepare(`UPDATE ${b.table} SET workspace_id=? WHERE id=?`);
  for (const id of b.ids) st.run(b.to, id);
  return { moved: b.ids.length };
});
