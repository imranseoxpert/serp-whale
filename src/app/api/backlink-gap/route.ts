import { handler, body } from "@/lib/api";
import { backlinkGap, type Filter } from "@/lib/tools/competitors";
export const POST = handler(async (req) => {
  const b = await body<{ mine: string; competitors: string[]; mode: "any" | "all"; limit?: number; offset?: number; filters?: Filter[] }>(req);
  if (!b.mine || !b.competitors?.length) throw new Error("Your domain and at least one competitor are required");
  return backlinkGap(b.mine, b.competitors, { mode: b.mode ?? "any", limit: b.limit, offset: b.offset, filters: b.filters });
});
