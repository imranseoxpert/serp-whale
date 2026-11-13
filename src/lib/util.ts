export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  if (!rows.length) return "";
  const cols = columns ?? Array.from(rows.reduce((s, r) => { Object.keys(r).forEach((k) => s.add(k)); return s; }, new Set<string>()));
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

export function parseLines(s: string): string[] {
  return Array.from(new Set(s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)));
}

export function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export function domainOf(url: string): string {
  try {
    return new URL(url.startsWith("http") ? url : "https://" + url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return url.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase();
  }
}

export function cleanDomain(input: string): string {
  return domainOf(input.trim());
}

export function matchesDomain(url: string, domain: string, includeSubdomains = true): boolean {
  const h = domainOf(url);
  const d = cleanDomain(domain);
  return h === d || (includeSubdomains && h.endsWith("." + d));
}

export function fmtNum(n: unknown, digits = 0): string {
  if (n === null || n === undefined || n === "" || Number.isNaN(Number(n))) return "–";
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function fmtMoney(n: unknown): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "–";
  return "$" + Number(n).toFixed(Number(n) < 1 ? 4 : 2);
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function pMap<T, R>(items: T[], fn: (item: T, i: number) => Promise<R>, concurrency = 5): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

export function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function daysAgoIso(n: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Normalize a result URL for comparisons: lowercase host without www, no query/hash, no trailing slash. */
export function normUrl(u: string | null | undefined): string {
  if (!u) return "";
  try { const x = new URL(u); return (x.hostname.replace(/^www\./, "").toLowerCase() + x.pathname.replace(/\/+$/, "")).toLowerCase(); } catch { return u.toLowerCase(); }
}
