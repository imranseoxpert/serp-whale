import { handler, body, num } from "@/lib/api";
import { startNap, DEFAULT_TERMS, expandTerms, type NapConfig } from "@/lib/tools/nap";
export const GET = handler(async () => ({ defaultTerms: DEFAULT_TERMS }));
export const POST = handler(async (req, { ws }) => { const b = await body<NapConfig & { preview?: boolean }>(req); const c: NapConfig = { ...b, phones: (b.phones ?? []).map((p) => p.trim()).filter(Boolean), terms: b.terms?.length ? b.terms : DEFAULT_TERMS, exclude: b.exclude ?? [], location_code: num(b.location_code, 2840), device: b.device ?? "desktop", method: b.method ?? "dfs" }; if (!c.business) throw new Error("Business name required"); if (b.preview) return { terms: expandTerms(c) }; return { id: startNap(ws, c) }; });
