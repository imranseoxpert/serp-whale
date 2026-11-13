import { handler, body } from "@/lib/api";
import { runTracker } from "@/lib/tools/rank-tracker";
export const POST = handler(async (req, { params }) => {
  const b = await body<{ keywordIds?: number[] }>(req);
  return { snapshot: await runTracker(Number(params.id), { keywordIds: b.keywordIds, type: b.keywordIds?.length ? "partial" : "manual" }) };
});
