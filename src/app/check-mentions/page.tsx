"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox } from "@/components/ui";
import { ReportsIndex } from "@/components/Reports";
export default function CheckMentions() {
  const router = useRouter(); const [text, setText] = useState(""); const [name, setName] = useState(""); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const pairs = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [url, ...rest] = l.split(/\s*[|\t]\s*|,(?=[^,]*$)/); return { url, keyword: rest.join(" ").trim() }; }).filter((p) => p.url && p.keyword);
  const run = async () => { setBusy(true); setErr(null); try { const r = await api<{ id: number }>("/api/check-mentions", { body: { name, pairs } }); router.push(`/check-mentions/${r.id}`); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <Page title="Bulk Check Mentions" desc="Does each page actually mention its target keyword? Checks title, meta description, H1, H2, H3+, body (with count and density), image alt text and the URL slug. Free — fetches the pages directly.">
    <Card className="mb-4"><Field label="URL | keyword — one pair per line (also accepts URL, keyword or tab-separated)"><textarea className="input h-48 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={"https://example.com/blog/standing-desk | standing desk\nhttps://example.com/pricing | pricing"} /></Field><div className="flex items-end gap-3 mt-2"><Field label="Report name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field><Button variant="primary" loading={busy} onClick={run} disabled={!pairs.length}>Check {pairs.length} pairs</Button></div><ErrorBox error={err} /></Card>
    <ReportsIndex tool="check-mentions" basePath="/check-mentions" />
  </Page>;
}
