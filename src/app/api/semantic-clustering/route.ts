import { handler, body, num } from "@/lib/api";
import { startSemantic, type SemConfig } from "@/lib/tools/semantic-clustering";

export const POST = handler(async (req, { ws }) => {
  const b = await body<SemConfig>(req);
  if (!b.keywords?.length) throw new Error("No keywords");
  return { id: startSemantic(ws, { ...b, threshold: num(b.threshold, 0.8) }) };
});
