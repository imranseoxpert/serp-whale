import { createReport, runJob, addItems } from "../reports";
import { fetchSerp } from "../serp";
import { pMap } from "../util";

export const DEFAULT_TERMS = [
  '"[business]" "[phone]"', '"[business]" "[address_line_1]"', '"[business]" "[address_line_1]" - "[phone]"', '"[phone]" - "[address_line_1]" - "[business]"', '"[business]" "[city]" "[phone]"', '"[business]" "[city]" "[state]"', '"[address_line_1]" "[city]" "[postal_code]"', '"[address_line_1]" "[phone]"', '"[phone]"', '"[business]" "[postal_code]"', '"[business]" "[city]" "[address_line_1]"', '"[business]" reviews "[city]"', '"[business]" "[address_line_2]" "[city]"', '"[business]" "[state]" "[phone]"',
];
export type NapConfig = { name?: string; business: string; address_line_1: string; address_line_2?: string; city: string; state: string; postal_code: string; phones: string[]; location_code: number; location_name: string; language_code: string; device: "desktop" | "mobile"; terms: string[]; exclude: string[]; method: "dfs" | "own_ip" | "proxies" };

export function expandTerms(c: NapConfig): { term: string; template: string }[] {
  const out: { term: string; template: string }[] = [];
  const phones = c.phones.length ? c.phones : [""];
  for (const t of c.terms) for (const phone of phones) {
    const term = t.replace(/\[business\]/g, c.business).replace(/\[address_line_1\]/g, c.address_line_1).replace(/\[address_line_2\]/g, c.address_line_2 ?? "").replace(/\[city\]/g, c.city).replace(/\[state\]/g, c.state).replace(/\[postal_code\]/g, c.postal_code).replace(/\[phone\]/g, phone).replace(/""\s*/g, "").replace(/\s+/g, " ").trim();
    if (!term || (t.includes("[phone]") && !phone) || (t.includes("[address_line_2]") && !c.address_line_2)) continue;
    const full = term + c.exclude.map((d) => ` -site:${d}`).join("");
    if (!out.some((o) => o.term === full)) out.push({ term: full, template: t });
  }
  return out;
}

export function startNap(ws: number, c: NapConfig) {
  const terms = expandTerms(c);
  const id = createReport(ws, "nap-finder", c.name || `${c.business} · N.A.P`, { ...c, expanded: terms.length }, terms.length);
  runJob(id, async (ctx) => {
    let done = 0; const rows: { key: string; data: Record<string, unknown> }[] = [];
    await pMap(terms, async (t) => {
      if (ctx.cancelled()) return;
      try {
        const s = await fetchSerp(t.term, { location_code: c.location_code, language_code: c.language_code, device: c.device, depth: 30, method: c.method, tool: "nap-finder", cacheSec: 7 * 86400 });
        ctx.cost(s.cost);
        for (const o of s.organic) if (o.url) rows.push({ key: `${t.term}::${o.url}`, data: { term: t.term, template: t.template, position: o.position, url: o.url, domain: o.domain, title: o.title, snippet: o.description, mentions_phone: c.phones.some((p) => p && (o.description ?? "").replace(/\D/g, "").includes(p.replace(/\D/g, ""))), mentions_address: (o.description ?? "").toLowerCase().includes(c.address_line_1.toLowerCase()), mentions_name: (o.title + " " + (o.description ?? "")).toLowerCase().includes(c.business.toLowerCase()) } });
      } catch (e) { ctx.log(`${t.term}: ${(e as Error).message}`); }
      done++; ctx.progress(done);
    }, c.method === "dfs" ? 6 : 1);
    addItems(id, "row", rows);
    const domains = new Set(rows.map((r) => r.data.domain));
    return { results: rows.length, domains: domains.size };
  });
  return id;
}
