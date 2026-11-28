"use client";
import { useMemo, useState } from "react";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Spinner, Empty, Badge, money } from "@/components/ui";
import { LocLang, type Loc } from "@/components/pickers";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, Legend } from "recharts";

type Org = { rank: number; domain: string; url: string; title: string; etv: number | null };
type Snap = { date: string; features: string[]; organic: Org[]; total_results: number | null };
type Res = { keyword: string; snapshots: Snap[]; cost: number };

/** Stable color per domain so the same site keeps its color across dates. */
function colorOf(d: string) {
  let h = 0;
  for (const c of d) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 65% 55%)`;
}

export default function SerpHistory() {
  const [keyword, setKeyword] = useState("");
  const [loc, setLoc] = useState<Loc | null>(null);
  const [lang, setLang] = useState("en");
  const [months, setMonths] = useState(12);
  const [depth, setDepth] = useState(10);
  const [res, setRes] = useState<Res | null>(null);
  const [focus, setFocus] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<Res>("/api/serp-history", { body: { keyword, location_code: loc?.location_code, language_code: lang, months } });
      setRes(r);
      const last = r.snapshots.at(-1);
      setFocus((last?.organic ?? []).slice(0, 3).map((o) => o.domain));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const domains = useMemo(() => {
    const seen = new Map<string, number>();
    for (const s of res?.snapshots ?? []) for (const o of s.organic.slice(0, depth)) seen.set(o.domain, Math.min(seen.get(o.domain) ?? 99, o.rank));
    return [...seen.entries()].sort((a, b) => a[1] - b[1]).map(([d]) => d);
  }, [res, depth]);
  const chart = (res?.snapshots ?? []).map((s) => {
    const row: Record<string, string | number | null> = { date: s.date };
    for (const d of focus) row[d] = s.organic.find((o) => o.domain === d)?.rank ?? null;
    return row;
  });
  const snaps = res?.snapshots ?? [];
  return (
    <Page title="SERP History" desc="See how Google's top results for a keyword changed over time: who gained, who dropped, and when SERP features appeared (DataForSEO Labs historical SERPs).">
      <Card className="mb-4">
        <div className="grid md:grid-cols-[2fr_1.4fr_1fr_0.8fr_auto] gap-3 items-end">
          <Field label="Keyword"><input className="input" placeholder="oud perfume" value={keyword} onChange={(e) => setKeyword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && keyword && run()} /></Field>
          <LocLang loc={loc} setLoc={setLoc} lang={lang} setLang={setLang} countriesOnly />
          <Field label="Period"><select className="input" value={months} onChange={(e) => setMonths(Number(e.target.value))}>{[3, 6, 12, 24].map((m) => <option key={m} value={m}>Last {m} months</option>)}</select></Field>
          <Button variant="primary" loading={busy} disabled={!keyword.trim()} onClick={run}>Show history</Button>
        </div>
        <ErrorBox error={err} />
      </Card>
      {busy && !res && <Spinner label="Loading past SERPs…" />}
      {res && snaps.length === 0 && <Empty>DataForSEO has no stored SERPs for this keyword and location in that period. Try a more popular keyword or a longer period.</Empty>}
      {res && snaps.length > 0 && (
        <>
          <Card title="Position over time" className="mb-4" actions={<span className="text-xs text-muted">{snaps.length} snapshots · cost {money(res.cost, 4)}</span>}>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {domains.map((d) => (
                <button key={d} onClick={() => setFocus((f) => (f.includes(d) ? f.filter((x) => x !== d) : [...f, d].slice(-8)))} className={`text-xs rounded-full border px-2 py-0.5 ${focus.includes(d) ? "border-transparent text-white" : "border-line text-muted hover:text-ink"}`} style={focus.includes(d) ? { background: colorOf(d) } : undefined}>{d}</button>
              ))}
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={chart}>
                <XAxis dataKey="date" fontSize={11} /><YAxis reversed domain={[1, depth]} allowDecimals={false} fontSize={11} width={30} /><Tooltip /><Legend />
                {focus.map((d) => <Line key={d} type="monotone" dataKey={d} stroke={colorOf(d)} strokeWidth={2} dot connectNulls={false} />)}
              </LineChart>
            </ResponsiveContainer>
          </Card>
          <Card title="Top results by date" actions={<select className="input !w-auto !py-1 text-xs" value={depth} onChange={(e) => setDepth(Number(e.target.value))}><option value={10}>Top 10</option><option value={20}>Top 20</option></select>}>
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th className="w-10">#</th>{snaps.map((s) => <th key={s.date}>{s.date}</th>)}</tr></thead>
                <tbody>
                  {Array.from({ length: depth }, (_, i) => i + 1).map((rank) => (
                    <tr key={rank}>
                      <td className="text-muted tabular-nums">{rank}</td>
                      {snaps.map((s) => {
                        const o = s.organic.find((x) => x.rank === rank);
                        return <td key={s.date} className="min-w-[160px]">{o ? <a href={o.url} target="_blank" rel="noreferrer" title={o.title} className="flex items-center gap-1.5 text-xs hover:underline"><span className="h-2 w-2 rounded-full shrink-0" style={{ background: colorOf(o.domain) }} /><span className="truncate max-w-[170px]">{o.domain}</span></a> : <span className="text-muted">–</span>}</td>;
                      })}
                    </tr>
                  ))}
                  <tr>
                    <td className="text-muted text-xs">SERP features</td>
                    {snaps.map((s) => <td key={s.date}><div className="flex flex-wrap gap-1">{s.features.map((f) => <Badge key={f}>{f.replaceAll("_", " ")}</Badge>)}</div></td>)}
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </Page>
  );
}
