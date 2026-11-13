import { handler, body, num } from "@/lib/api";
import { contentGap } from "@/lib/tools/competitors";
export const POST = handler(async (req) => {
  const b = await body<{ mine: string; competitors: string[]; mode: "missing" | "shared" | "weak"; location_code: number; language_code: string; limit?: number }>(req);
  if (!b.mine || !b.competitors?.length) throw new Error("Your domain and at least one competitor are required");
  return contentGap(b.mine, b.competitors, { location_code: num(b.location_code, 2840), language_code: b.language_code || "en" }, b.mode ?? "missing", b.limit);
});
