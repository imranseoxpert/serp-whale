import { handler, body, num } from "@/lib/api";
import { startAutocomplete, type AutoConfig } from "@/lib/tools/autocomplete";
import { parseLines } from "@/lib/util";
import { getDb } from "@/lib/db";

export const POST = handler(async (req, { ws }) => {
  const b = await body<Omit<AutoConfig, "seeds" | "exclude" | "country_iso"> & { seeds: string; exclude: string }>(req);
  const seeds = parseLines(b.seeds ?? "").map((s) => s.slice(0, 200));
  if (!seeds.length) throw new Error("Add at least one seed keyword");
  const loc = getDb().prepare("SELECT country_iso_code FROM locations WHERE location_code=? LIMIT 1").get(num(b.location_code, 2840)) as { country_iso_code: string } | undefined;
  return { id: startAutocomplete(ws, { ...b, seeds, exclude: parseLines(b.exclude ?? ""), country_iso: loc?.country_iso_code ?? "US", location_code: num(b.location_code, 2840), workers: num(b.workers, 5) }) };
});
