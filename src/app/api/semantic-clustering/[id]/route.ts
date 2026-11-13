import { handler, body } from "@/lib/api";
import { reclusterSemantic } from "@/lib/tools/semantic-clustering";
export const POST = handler(async (req, { params }) => {
  const b = await body<{ threshold: number }>(req);
  return reclusterSemantic(Number(params.id), Number(b.threshold));
});
