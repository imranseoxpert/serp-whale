"use client";
import Link from "next/link";
import { usePoll, api } from "@/components/api";
import { Page, Spinner, Empty, Badge } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { ENGINES } from "@/lib/shared/engines";

type T = { id: number; name: string; brands: { name: string; main?: boolean }[]; engines: string[]; terms: unknown[]; runs: number; last_status: string | null; last_run_at: string | null; schedule_days: number; competitors: string[] };

export default function LlmList() {
  const { data, loading, reload } = usePoll<T[]>("/api/llm-tracker", (d) => !!d?.some((t) => t.last_status === "running"), 5000);
  if (loading && !data) return <Spinner />;
  return (
    <Page title="LLM Rank Tracker" desc="Track how often AI engines mention, rank and cite your brand: Google AI Overview, Google AI Mode, ChatGPT (with and without web search), Gemini, Perplexity and Claude. Visibility, top-3 rate, average position, sentiment, competitors and citations over time." actions={<Link href="/llm-rank-tracker/new" className="btn btn-primary">New tracker</Link>}>
      {!data?.length ? <Empty>No LLM trackers yet.</Empty> : <DataTable rows={data} rowKey={(r) => r.id} columns={[
        { key: "name", label: "Tracker", render: (t) => <div><Link href={`/llm-rank-tracker/${t.id}`} className="font-medium hover:underline">{t.name}</Link><div className="text-xs text-muted">{t.brands.map((b) => b.name).join(", ")} · {t.competitors.length} competitors</div></div> },
        { key: "engines", label: "Engines", render: (t) => <span className="text-xs">{t.engines.map((e) => ENGINES.find((x) => x.id === e)?.name ?? e).join(", ")}</span> },
        { key: "terms", label: "Terms", numeric: true, render: (t) => t.terms.length },
        { key: "runs", label: "Runs", numeric: true },
        { key: "last_status", label: "Status", render: (t) => t.last_status === "running" ? <Badge tone="warn">running</Badge> : t.last_status ? <Badge tone="ok">{t.last_status}</Badge> : <Badge>never run</Badge> },
        { key: "schedule_days", label: "Schedule", render: (t) => t.schedule_days === 1 ? "daily" : t.schedule_days === 7 ? "weekly" : t.schedule_days === 30 ? "monthly" : "on demand" },
        { key: "last_run_at", label: "Last run", render: (t) => <span className="text-xs text-muted">{t.last_run_at ?? "–"}</span> },
        { key: "id", label: "", render: (t) => <button className="text-xs text-bad" onClick={async () => { if (confirm("Delete tracker?")) { await api(`/api/llm-tracker/${t.id}`, { method: "DELETE" }); reload(); } }}>delete</button> },
      ]} />}
    </Page>
  );
}
