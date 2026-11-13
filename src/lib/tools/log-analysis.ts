import { createReport, runJob, addItems } from "../reports";

import { BOTS } from "../shared/bots";
export { BOTS };

const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) (\S+)(?: "([^"]*)" "([^"]*)")?/;
const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

export type LogLine = { ip: string; date: string; hour: number; method: string; path: string; status: number; bytes: number; referer: string; ua: string; bot: string | null; kind: string | null };

export function parseLine(line: string): LogLine | null {
  if (line.startsWith("{")) {
    try { const jr = JSON.parse(line) as Record<string, unknown>; const ua = String(jr.ClientRequestUserAgent ?? jr.http_user_agent ?? jr.user_agent ?? jr.ua ?? ""); const ts = String(jr.EdgeStartTimestamp ?? jr.time ?? jr.timestamp ?? jr["@timestamp"] ?? ""); const d = new Date(ts.length === 19 && /^\d+$/.test(ts) ? Number(ts) / 1e6 : ts); const bot = BOTS.find((b) => b.re.test(ua)); return { ip: String(jr.ClientIP ?? jr.remote_addr ?? jr.ip ?? ""), date: isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10), hour: isNaN(d.getTime()) ? 0 : d.getUTCHours(), method: String(jr.ClientRequestMethod ?? jr.request_method ?? jr.method ?? "GET"), path: String(jr.ClientRequestURI ?? jr.request_uri ?? jr.uri ?? jr.path ?? "/"), status: Number(jr.EdgeResponseStatus ?? jr.status ?? 0), bytes: Number(jr.EdgeResponseBytes ?? jr.body_bytes_sent ?? jr.bytes ?? 0), referer: String(jr.ClientRequestReferer ?? jr.http_referer ?? ""), ua, bot: bot?.id ?? null, kind: bot?.kind ?? null }; } catch { return null; }
  }
  const m = COMBINED.exec(line);
  if (!m) return null;
  const [, ip, dt, method, path, status, bytes, referer = "", ua = ""] = m;
  const dm = dt.match(/^(\d{2})\/(\w{3})\/(\d{4}):(\d{2})/);
  const date = dm ? `${dm[3]}-${MONTHS[dm[2]] ?? "01"}-${dm[1]}` : "";
  const bot = BOTS.find((b) => b.re.test(ua));
  return { ip, date, hour: dm ? Number(dm[4]) : 0, method, path, status: Number(status), bytes: bytes === "-" ? 0 : Number(bytes), referer, ua, bot: bot?.id ?? null, kind: bot?.kind ?? null };
}

export type RobotsRules = Record<string, { allow: string[]; disallow: string[] }>;
export function parseRobots(txt: string): RobotsRules {
  const rules: RobotsRules = {}; let agents: string[] = []; let lastWasRule = false;
  for (const raw of txt.split(/\r?\n/)) { const line = raw.replace(/#.*/, "").trim(); if (!line) continue; const [k, ...rest] = line.split(":"); const v = rest.join(":").trim(); const key = k.trim().toLowerCase(); if (key === "user-agent") { if (lastWasRule) agents = []; lastWasRule = false; agents.push(v.toLowerCase()); rules[v.toLowerCase()] ??= { allow: [], disallow: [] }; } else if (key === "disallow" || key === "allow") { lastWasRule = true; for (const a of agents) rules[a][key].push(v); } }
  return rules;
}
function robotsBlocks(rules: RobotsRules, botName: string, path: string): boolean {
  const ua = botName.toLowerCase();
  const group = Object.keys(rules).find((a) => a !== "*" && ua.includes(a)) ?? (rules["*"] ? "*" : null);
  if (!group) return false;
  const match = (pats: string[]) => pats.filter(Boolean).map((p) => ({ p, re: new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\$$/, "$")) })).filter((x) => x.re.test(path)).sort((a, b) => b.p.length - a.p.length)[0];
  const d = match(rules[group].disallow), a = match(rules[group].allow);
  if (!d) return false; if (a && a.p.length >= d.p.length) return false; return true;
}

export type LogConfig = { name?: string; robots?: string; sitemapUrls?: string[]; staleDays?: number };

export function startLogAnalysis(ws: number, c: LogConfig, lines: string[]) {
  const id = createReport(ws, "log-analysis", c.name || `Log analysis · ${lines.length.toLocaleString()} lines`, { ...c, lines: lines.length, sitemapUrls: (c.sitemapUrls ?? []).length }, lines.length);
  runJob(id, async (ctx) => {
    const rules = c.robots ? parseRobots(c.robots) : {};
    const daily = new Map<string, Record<string, number>>(); const perBot = new Map<string, { hits: number; bytes: number; statuses: Record<string, number>; paths: Map<string, number>; lastSeen: string; hours: number[] }>(); const pathsAll = new Map<string, { hits: number; bots: Set<string>; lastSeen: string; statuses: Record<string, number> }>(); const violations = new Map<string, { bot: string; path: string; hits: number }>(); const statusTotals: Record<string, number> = {};
    let parsed = 0, botHits = 0, humanHits = 0, aiHits = 0, searchHits = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = parseLine(lines[i]); if (!l) continue; parsed++;
      statusTotals[String(l.status)[0] + "xx"] = (statusTotals[String(l.status)[0] + "xx"] ?? 0) + 1;
      if (!l.bot) { humanHits++; continue; }
      botHits++; if (l.kind === "ai") aiHits++; if (l.kind === "search") searchHits++;
      const d = daily.get(l.date) ?? {}; d[l.bot] = (d[l.bot] ?? 0) + 1; daily.set(l.date, d);
      const pb = perBot.get(l.bot) ?? { hits: 0, bytes: 0, statuses: {} as Record<string, number>, paths: new Map<string, number>(), lastSeen: "", hours: new Array(24).fill(0) as number[] }; pb.hits++; pb.bytes += l.bytes; pb.statuses[l.status] = (pb.statuses[l.status] ?? 0) + 1; pb.paths.set(l.path, (pb.paths.get(l.path) ?? 0) + 1); if (l.date > pb.lastSeen) pb.lastSeen = l.date; pb.hours[l.hour]++; perBot.set(l.bot, pb);
      const pa = pathsAll.get(l.path) ?? { hits: 0, bots: new Set<string>(), lastSeen: "", statuses: {} as Record<string, number> }; pa.hits++; pa.bots.add(l.bot); if (l.date > pa.lastSeen) pa.lastSeen = l.date; pa.statuses[l.status] = (pa.statuses[l.status] ?? 0) + 1; pathsAll.set(l.path, pa);
      if (c.robots) { const name = BOTS.find((b) => b.id === l.bot)!.name.split(" ")[0]; if (robotsBlocks(rules, name, l.path)) { const k = `${l.bot}::${l.path}`; const v = violations.get(k) ?? { bot: l.bot, path: l.path, hits: 0 }; v.hits++; violations.set(k, v); } }
      if (i % 50000 === 0) ctx.progress(i);
    }
    ctx.progress(lines.length);
    const sum = (st: Record<string, number>, p: string) => Object.entries(st).filter(([s]) => s.startsWith(p)).reduce((a, [, n]) => a + n, 0);
    const botRows = Array.from(perBot).map(([bot, v]) => ({ bot, name: BOTS.find((b) => b.id === bot)?.name ?? bot, kind: BOTS.find((b) => b.id === bot)?.kind ?? "other", hits: v.hits, bytes: v.bytes, last_seen: v.lastSeen, s2xx: sum(v.statuses, "2"), s3xx: sum(v.statuses, "3"), s4xx: sum(v.statuses, "4"), s5xx: sum(v.statuses, "5"), unique_paths: v.paths.size, top_paths: Array.from(v.paths).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([p, n]) => `${p} (${n})`), hours: v.hours }));
    addItems(id, "bot", botRows.map((r) => ({ key: r.bot, data: r })));
    addItems(id, "daily", Array.from(daily).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ key: date, data: { date, ...v } })));
    const pathRows = Array.from(pathsAll).map(([path, v]) => ({ path, hits: v.hits, bots: Array.from(v.bots), last_seen: v.lastSeen, s4xx: sum(v.statuses, "4"), s5xx: sum(v.statuses, "5") })).sort((a, b) => b.hits - a.hits);
    addItems(id, "path", pathRows.slice(0, 5000).map((r) => ({ key: r.path, data: r })));
    addItems(id, "violation", Array.from(violations.values()).map((v) => ({ key: `${v.bot}::${v.path}`, data: { ...v, name: BOTS.find((b) => b.id === v.bot)?.name } })));
    const staleDays = c.staleDays ?? 30; const crawledPaths = new Map(pathRows.filter((p) => p.bots.includes("googlebot")).map((p) => [p.path, p.last_seen]));
    const latest = Array.from(daily.keys()).sort().pop() ?? new Date().toISOString().slice(0, 10);
    const stale: { url: string; last_crawl: string | null; days: number | null }[] = [];
    for (const u of c.sitemapUrls ?? []) { let p = "/"; try { p = new URL(u).pathname; } catch { continue; } const last = crawledPaths.get(p) ?? crawledPaths.get(p.replace(/\/$/, "")) ?? null; const days = last ? Math.round((new Date(latest).getTime() - new Date(last).getTime()) / 86400000) : null; if (days == null || days >= staleDays) stale.push({ url: u, last_crawl: last, days }); }
    addItems(id, "stale", stale.map((s) => ({ key: s.url, data: s })));
    if (c.sitemapUrls?.length) { const sm = new Set(c.sitemapUrls.map((u) => { try { return new URL(u).pathname.replace(/\/$/, ""); } catch { return u; } })); addItems(id, "orphan", pathRows.filter((p) => p.bots.includes("googlebot") && !sm.has(p.path.split("?")[0].replace(/\/$/, "")) && !/\.(css|js|png|jpe?g|gif|svg|webp|ico|woff2?|xml|txt|json)$/i.test(p.path)).slice(0, 2000).map((p) => ({ key: p.path, data: { path: p.path, hits: p.hits, last_seen: p.last_seen } }))); }
    return { parsed, botHits, humanHits, aiHits, searchHits, bots: botRows.length, statusTotals, violations: violations.size, stale: stale.length, days: daily.size };
  });
  return id;
}
