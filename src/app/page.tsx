"use client";
import Link from "next/link";
import { useApi } from "@/components/api";
import { Card, Stat, Spinner, ErrorBox, fmt, money, Page } from "@/components/ui";
import { NAV } from "@/lib/nav";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";

type Dash = { balance: { balance: number; login: string } | null; balanceError: string | null; spend: { d: string; cost: number; calls: number }[]; byTool: { tool: string; cost: number; calls: number }[]; totals: { cost: number; calls: number; cached: number }; tasks: { needsAttention: number; waiting: number; ready: number }; recent: { id: number; tool: string; name: string; status: string; progress: number; total: number; cost: number; created_at: string }[]; counts: Record<string, number>; configured: boolean };

export default function Dashboard() {
  const { data, loading, error } = useApi<Dash>("/api/dashboard");
  if (loading && !data) return <Spinner />;
  return (
    <Page title="Dashboard" desc="DataForSEO balance, spend, queued task health and recent work in this workspace.">
      <ErrorBox error={error} />
      {!data?.configured && (
        <div className="rounded-md border border-amber-200 bg-amber-50 text-amber-900 text-sm px-3 py-2 mb-4">
          Add your DataForSEO login and password in <Link className="underline" href="/settings">Settings</Link> to unlock the data tools. Free tools (Autocomplete, Sitemap Extractor, Check Mentions, Log Analysis, SERP UULE, GSC) work without it.
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mb-4">
        <Stat label="DataForSEO balance" value={data?.balance ? money(data.balance.balance, 2) : "–"} sub={data?.balance?.login ?? data?.balanceError ?? "not connected"} />
        <Stat label="Spend (30 days)" value={money(data?.totals?.cost ?? 0, 2)} sub={`${fmt(data?.totals?.calls)} calls · ${fmt(data?.totals?.cached)} cached`} />
        <Stat label="Waiting on DataForSEO" value={fmt(data?.tasks.waiting)} sub={<Link href="/task-monitor" className="underline">Task monitor</Link>} />
        <Stat label="Needs attention" value={fmt(data?.tasks.needsAttention)} tone={data?.tasks.needsAttention ? "bad" : undefined} sub="failed / rejected / expired" />
        <Stat label="Rank trackers" value={fmt(data?.counts.rank_trackers)} sub={`${fmt(data?.counts.gmb_trackers)} GMB · ${fmt(data?.counts.llm_trackers)} LLM`} />
        <Stat label="Reports" value={fmt(data?.counts.reports)} sub={`${fmt(data?.counts.keyword_lists)} keyword lists · ${fmt(data?.counts.gsc)} GSC`} />
      </div>
      <div className="grid lg:grid-cols-3 gap-4 mb-4">
        <Card title="Daily spend (USD)" className="lg:col-span-2">
          <div className="h-48">
            <ResponsiveContainer>
              <BarChart data={data?.spend ?? []}>
                <XAxis dataKey="d" tick={{ fontSize: 10 }} tickFormatter={(d) => d.slice(5)} />
                <YAxis tick={{ fontSize: 10 }} width={40} />
                <Tooltip formatter={(v) => money(Number(v), 3)} />
                <Bar dataKey="cost" fill="#0f766e" radius={3} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Spend by tool (30 days)">
          <table className="table text-xs">
            <tbody>{(data?.byTool ?? []).map((t) => <tr key={t.tool}><td>{t.tool ?? "–"}</td><td className="num">{fmt(t.calls)}</td><td className="num">{money(t.cost, 3)}</td></tr>)}</tbody>
          </table>
        </Card>
      </div>
      <div className="grid lg:grid-cols-3 gap-4">
        <Card title="Recent reports" className="lg:col-span-1">
          {(data?.recent ?? []).length === 0 && <div className="text-muted text-sm">Nothing yet.</div>}
          <ul className="text-sm divide-y divide-line">
            {(data?.recent ?? []).map((r) => (
              <li key={r.id} className="py-1.5 flex items-center gap-2">
                <Link href={`/${r.tool}/${r.id}`} className="truncate hover:underline">{r.name}</Link>
                <span className="badge ml-auto">{r.tool}</span>
                <span className={`badge ${r.status === "done" ? "badge-ok" : r.status === "error" ? "badge-bad" : "badge-warn"}`}>{r.status}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="All tools" className="lg:col-span-2">
          <div className="grid md:grid-cols-2 gap-x-6 gap-y-1 text-sm">
            {NAV.slice(1).map((g) => (
              <div key={g.label} className="mb-2">
                <div className="text-[11px] uppercase tracking-wide text-muted mb-1">{g.label}</div>
                {g.items.map((i) => <Link key={i.href} href={i.href} className="block hover:underline truncate" title={i.desc}>{i.label}{i.dfs && <span className="text-muted text-[10px] ml-1">DFS</span>}</Link>)}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </Page>
  );
}
