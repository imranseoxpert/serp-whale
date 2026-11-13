import { handler, body, num } from "@/lib/api";
import { explore, overview } from "@/lib/tools/keyword-explorer";

export const POST = handler(async (req, { ws }) => {
  const b = await body<{ seed: string; mode: "suggestions" | "related" | "ideas" | "questions" | "longtail" | "overview"; engine: "google" | "bing"; location_code: number; language_code: string; limit?: number; keywords?: string[] }>(req);
  if (b.mode === "overview") return overview({ keywords: b.keywords ?? [b.seed], engine: b.engine ?? "google", location_code: num(b.location_code, 2840), language_code: b.language_code || "en" });
  if (!b.seed?.trim()) throw new Error("Seed keyword required");
  return explore({ seed: b.seed.trim(), mode: b.mode ?? "suggestions", engine: b.engine ?? "google", location_code: num(b.location_code, 2840), language_code: b.language_code || "en", limit: num(b.limit, 300), ws });
});
