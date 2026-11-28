"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/api";
import { Page, Card, Field, Button, ErrorBox, Toggle, fmt } from "@/components/ui";
import { ReportsIndex } from "@/components/Reports";

const LIMITS = [100, 200, 500, 1000, 5000, 10000, 15000, 20000, 100000];
const MAX = 100000;
const MAX_LIST = 20000;

type Source = "website" | "robots" | "sitemap" | "urls";
const SOURCES: { id: Source; label: string; help: string }[] = [
  { id: "website", label: "Website", help: "Crawl all the linked pages, starting from the homepage." },
  { id: "robots", label: "Robots.txt sitemap", help: "Crawl only the pages listed in the sitemap your robots.txt points to." },
  { id: "sitemap", label: "Enter sitemap URL", help: "Crawl only the pages listed in the sitemap you enter." },
  { id: "urls", label: "Import URLs from file", help: "Check exactly the URLs in a .txt, .csv or sitemap .xml file (no crawling)." },
];

/** Same rule as the server: every http(s) URL in the text, deduplicated, in order. */
function urlsIn(text: string) {
  const seen = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>,;]+/g)) seen.add(m[0].replace(/[.)\]]+$/, ""));
  return [...seen];
}

export default function SiteAudit() {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState("");
  const [subdomains, setSubdomains] = useState(true);
  const [limit, setLimit] = useState("500");
  const [source, setSource] = useState<Source>("website");
  const [sitemap, setSitemap] = useState("");
  const [urlText, setUrlText] = useState("");
  const [fileName, setFileName] = useState("");
  const [name, setName] = useState("");
  const [js, setJs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = Math.floor(Number(limit.replace(/[,\s]/g, "")));
  const limitOk = Number.isFinite(n) && n >= 1 && n <= MAX;
  const urls = useMemo(() => (source === "urls" ? urlsIn(urlText) : []), [source, urlText]);
  const used = source === "urls" ? Math.min(urls.length, limitOk ? n : 0, MAX_LIST) : limitOk ? n : 0;
  const ready = limitOk && (source === "urls" ? urls.length > 0 : target.trim() !== "" && (source !== "sitemap" || /^https?:\/\//.test(sitemap.trim())));
  const load = async (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    setUrlText(await f.text());
  };
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: number }>("/api/site-audit", {
        body: { target, subdomains, max_pages: n, source, sitemap_url: sitemap.trim(), urls: source === "urls" ? urls.slice(0, used).join("\n") : undefined, name: name || undefined, js },
      });
      router.push(`/site-audit/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  // DataForSEO On-Page with resources loaded: about $0.00045 per page; JavaScript + browser rendering about $0.006.
  const est = used * (js ? 0.006 : 0.00045);
  const help = SOURCES.find((s) => s.id === source)?.help;
  return (
    <Page title="Site Audit" desc="Crawl a website and find technical SEO issues: broken links, redirects, duplicate titles, missing tags, slow and non-indexable pages, with a health score (DataForSEO On-Page).">
      <Card className="mb-4">
        <div className="grid gap-4 max-w-3xl">
          {source !== "urls" && (
            <div className="grid md:grid-cols-[150px_1fr] gap-x-4 gap-y-1 items-center">
              <span className="label !mb-0">Scope</span>
              <div className="flex flex-wrap items-center gap-3">
                <input className="input flex-1 min-w-[220px]" placeholder="example.com" value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ready && run()} />
                <Toggle checked={subdomains} onChange={setSubdomains} label="Include all subdomains" />
              </div>
            </div>
          )}
          <div className="grid md:grid-cols-[150px_1fr] gap-x-4 gap-y-1 items-center">
            <span className="label !mb-0">Limit per audit</span>
            <div className="flex items-center gap-2">
              <input className={`input !w-36 ${limitOk ? "" : "!border-bad"}`} list="site-audit-limits" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="Limit per audit" />
              <datalist id="site-audit-limits">{LIMITS.map((l) => <option key={l} value={l}>{fmt(l)}</option>)}</datalist>
              <span className="text-sm text-muted">pages</span>
              {!limitOk && <span className="text-xs text-bad">Enter 1 to {fmt(MAX)}</span>}
            </div>
          </div>
          <div className="grid md:grid-cols-[150px_1fr] gap-x-4 gap-y-1 items-start">
            <span className="label !mb-0 md:pt-2">Pages to crawl</span>
            <div className="space-y-2">
              <select className="input !w-auto" value={source} onChange={(e) => setSource(e.target.value as Source)} aria-label="Pages to crawl">
                {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <div className="text-xs text-muted">{help}</div>
              {source === "sitemap" && <input className="input" placeholder="https://example.com/sitemap.xml" value={sitemap} onChange={(e) => setSitemap(e.target.value)} aria-label="Sitemap URL" />}
              {source === "urls" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => file.current?.click()}>Choose file…</Button>
                    <input ref={file} type="file" accept=".txt,.csv,.xml,text/plain,text/csv,application/xml,text/xml" className="hidden" onChange={(e) => load(e.target.files?.[0])} />
                    <span className="text-xs text-muted">{fileName || "or paste URLs below, one per line"}</span>
                  </div>
                  <textarea className="input h-32 font-mono text-xs" placeholder={"https://example.com/\nhttps://example.com/about"} value={urlText} onChange={(e) => setUrlText(e.target.value)} aria-label="URLs to check" />
                  <div className="text-xs text-muted">
                    {fmt(urls.length)} URLs found{urls.length > used ? ` · the first ${fmt(used)} will be checked (limit${urls.length > MAX_LIST ? `, max ${fmt(MAX_LIST)} per import` : ""})` : ""}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="grid md:grid-cols-[150px_1fr] gap-x-4 gap-y-1 items-center">
            <span className="label !mb-0">Audit name</span>
            <input className="input" placeholder="optional" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="md:pl-[166px] space-y-3">
            <Toggle checked={js} onChange={setJs} label="Render JavaScript (for React/Vue/Angular sites)" />
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" loading={busy} disabled={!ready} onClick={run}>Start audit</Button>
              <span className="text-xs text-muted">{used ? `Up to about $${est.toFixed(est < 0.1 ? 3 : 2)} for ${fmt(used)} pages.` : ""} You can leave this page while it runs.</span>
            </div>
          </div>
        </div>
        <ErrorBox error={err} />
      </Card>
      <ReportsIndex tool="site-audit" basePath="/site-audit" summaryCols={[
        { label: "Health", value: (r) => r.summary?.score != null ? `${Math.round(Number(r.summary.score))}/100` : "–" },
        { label: "Errors", value: (r) => fmt(r.summary?.errors) },
        { label: "Warnings", value: (r) => fmt(r.summary?.warnings) },
      ]} />
    </Page>
  );
}
