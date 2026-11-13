"use client";
import { useApi } from "@/components/api";
import { Page, Card, Pre, Spinner } from "@/components/ui";
export default function Mcp() {
  const { data } = useApi<{ tools: { name: string; description: string }[] }>("/api/mcp"); const settings = useApi<Record<string, string>>("/api/settings");
  const base = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const auth = settings.data?.app_password ? `,\n      "headers": { "Authorization": "Bearer <your app password or team token>" }` : "";
  return <Page title="MCP server (AI integration)" desc="Let Claude Desktop, Claude Code, Cursor, Codex, n8n, Make or Zapier query your SEO data in natural language: rank trackers, Maps grids, LLM visibility, Search Console performance, cannibalization, quick wins, keyword metrics, backlinks, traffic, content gaps, live SERPs, IndexNow and email. Streamable-HTTP transport, no extra process.">
    <div className="grid lg:grid-cols-2 gap-4">
      <Card title="Connect"><p className="text-sm mb-2">Endpoint: <span className="mono">{base}/api/mcp</span>{settings.data?.app_password ? " (protected by your app password; team tokens work too)" : " (no auth — set an app password before exposing the server)"}</p>
        <div className="text-xs font-medium mt-3">Claude Desktop / Claude Code (claude_desktop_config.json or `claude mcp add`)</div><Pre>{`{
  "mcpServers": {
    "seo-forge": {
      "type": "streamable-http",
      "url": "${base}/api/mcp"${auth}
    }
  }
}`}</Pre>
        <div className="text-xs font-medium mt-3">Claude Code CLI</div><Pre>{`claude mcp add --transport http seo-forge ${base}/api/mcp${settings.data?.app_password ? ' --header "Authorization: Bearer <password>"' : ""}`}</Pre>
        <div className="text-xs font-medium mt-3">Cursor (.cursor/mcp.json)</div><Pre>{`{ "mcpServers": { "seo-forge": { "url": "${base}/api/mcp" } } }`}</Pre>
        <div className="text-xs font-medium mt-3">n8n / Make / Zapier</div><p className="text-xs text-muted">Use the MCP Client node (n8n) with the URL above, or call tools directly with a JSON-RPC POST: <span className="mono">{`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"gsc_quick_wins","arguments":{"property_id":1}}}`}</span></p>
        <div className="text-xs font-medium mt-3">Example prompts</div><ul className="list-disc pl-5 text-sm"><li>“Which keywords dropped the most in my rank tracker this week and which pages do they rank with?”</li><li>“Find cannibalized queries on my site and suggest which page should win.”</li><li>“List quick-win keywords (positions 4–20) with 500+ impressions, then check their search volume.”</li><li>“Compare backlinks summary of example.com vs competitor.com.”</li></ul></Card>
      <Card title={`Tools (${data?.tools.length ?? 0})`}>{!data ? <Spinner /> : <ul className="divide-y divide-line text-sm">{data.tools.map((t) => <li key={t.name} className="py-1.5"><span className="mono font-medium">{t.name}</span><div className="text-xs text-muted">{t.description}</div></li>)}</ul>}</Card>
    </div>
  </Page>;
}
