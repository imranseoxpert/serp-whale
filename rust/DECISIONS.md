# SEO Forge → Rust + Tauri: decisions

All accepted by the user on 2026-11-27 ("Yes, all" to Q1–Q10). Numbers are never reused; a changed
decision gets a new ADR that supersedes the old one.

## ADR-001: Tauri shell with an embedded axum server
Status: accepted (2026-11-27)
Context: The app is an HTTP server (Next.js API routes) plus a web UI. The MCP endpoint (`/api/mcp`),
share links (`/share/{token}`) and team access from other browsers all need real HTTP.
Decision: One Rust binary. Tauri v2 owns the window; on start it binds an axum server on
127.0.0.1 (free port, or `PORT`) that serves `/api/*` and the static UI, and the window loads it.
Consequences: Same-origin fetches, cookies and the MCP endpoint keep working. No Tauri IPC commands
for app data. A headless mode (`seo-forge --server`) runs the same server without a window.

## ADR-002: Keep React; move from Next.js to a Vite SPA
Status: accepted (2026-11-27)
Context: Next.js needs Node at runtime. No Rust UI framework matches React's table, chart and map
libraries for polish.
Decision: The UI stays React + TypeScript + Tailwind v4, built by Vite into static files with React
Router. Small shims replace `next/link`, `next/navigation` and `next/dynamic`.
Consequences: No Node at runtime. The UI is a `keep` unit: it stays TypeScript, outside the Rust crates.

## ADR-003: Port the UI unchanged first, redesign after parity
Status: accepted (2026-11-27)
Decision: The first Vite build keeps today's screens so the old and new apps can be compared screen by
screen. Then a full redesign: design tokens, light and dark themes, a ⌘K palette, a native-style title
bar, virtualized tables, reworked dashboards.

## ADR-004: Scope is everything
Status: accepted (2026-11-27)
Decision: All 49 tools, plus the MCP server, scheduler, automations, S3 backups, SMTP email, team
login, share links, GSC/GA4 and the AI providers. Nothing is dropped.

## ADR-005: Equivalence bar
Status: accepted (2026-11-27)
Decision: Every `/api/*` route returns the same status and the same JSON, compared after normalizing
key order, timestamps, generated ids and durations. Error messages may be worded differently; the
status code and the presence of an `error` field must match.

## ADR-006: Recording budget
Status: accepted (2026-11-27)
Decision: Up to $3 of DataForSEO credit may be spent, once, recording real responses. The `cache`
table (72 entries already) is used first. Later checks replay the recordings and cost nothing.

## ADR-007: Same database, schema and data folder
Status: accepted (2026-11-27)
Decision: The Rust app opens the existing `seo-forge.sqlite` with the same tables and columns. The data
folder is `SEO_FORGE_DATA_DIR`, else the OS app-data folder Electron used (`userData/data`), with
`data/` in the working directory in dev. Settings keys and JSON blobs stay byte-compatible.
Consequences: Schema changes are additive only (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD`).

## ADR-008: Crates
Status: accepted (2026-11-27)
Decision: tokio, axum, tower-http (static files, CORS), rusqlite (`bundled`), reqwest (`rustls-tls`,
`json`, `gzip`), serde/serde_json (`preserve_order`), scraper (cheerio), quick-xml (fast-xml-parser),
csv (papaparse), lettre (nodemailer), a hand-written SigV4 signer over reqwest (AWS SDK), jsonwebtoken
(google-auth-library), chrono, uuid, regex (fancy-regex only where lookaround is needed), tauri v2.
MCP stays hand-written JSON-RPC.

## ADR-009: Targets
Status: accepted (2026-11-27)
Decision: macOS arm64 and x64, Windows 10/11 x64 (WebView2), built on GitHub Actions. No code
signing and no auto-updater for now. Size goal: installers under 20 MB.

## ADR-010: Checkpoints and cutover
Status: accepted (2026-11-27)
Decision: Work on the `tauri` branch; `main` keeps the Electron app and v1.0.0. Stop for the user's
go-ahead after (1) Rust core, (2) all APIs, (3) UI moved and redesigned, (4) installers. Ship as
v2.0.0 once replay passes; Electron is removed only when the user says so.

## ADR-011: Exact float round-trip for passed-through API values
Status: accepted (2026-11-27)
Context: Parity found last-digit differences (e.g. `14615.022319977637` vs `…636`) in DataForSEO values the
port only passes through. serde_json's default float parser is fast but not exact; V8's is exact.
Decision: serde_json is built with `float_roundtrip`. Numbers computed by the port use `db::num` (integral
floats print as integers, like JSON.stringify).
Consequences: Slightly slower float parsing; every passed-through number is bit-identical to the original.

## ADR-012: Scheduled LLM and review runs work
Status: accepted (2026-11-27, user: "Yes, fix and go")
Context: The original scheduler read `schedule_hour` from every tracker table; llm_trackers and review_fetchers have no
such column, so the query threw, the tick ended early and those schedules (plus GSC sync and backups that tick) never ran.
Decision: When a table has no `schedule_hour`, the tracker runs as soon as it is due; the rest of the tick continues.
Consequences: A deliberate behavior difference from the original. MCP auth also rejects `Bearer undefined` (security).

## ADR-013: The app is renamed Serpsmith
Status: accepted (2026-11-27, user: "change the app name, already this name is established in the market"; picked Serpsmith)
Context: "SEO Forge" is already used by another product. Candidates were searched: Rankwright is an SEO agency;
Serpsmith, Rankloom and Serplane showed no product (a web search, not a trademark check).
Decision: Every user-visible name is Serpsmith: window/page titles, sidebar, sign-in, report and email defaults, MCP
server name, user agents, bundle id `app.serpsmith.desktop`, executable `serpsmith`, installers. The desktop data folder
is `<data_dir>/Serpsmith/data`; on first launch, if it is missing and `<data_dir>/SEO Forge/data` has a database, that
folder is copied across (the original is kept). Internal names stay so data and integrations keep working: database file
`seo-forge.sqlite`, backup salt/default key and `seo-forge-` backup prefix (old encrypted backups still decrypt), env vars
`SEO_FORGE_*`, crate `seo-forge-server`, webhook header `x-seo-forge-secret`, cookie names.
Consequences: Existing MCP client configs keep working (same URL) but show the old key until re-added. The GitHub
repository is still named seo-forge; renaming it is the user's call. The Electron build's data folder follows its
productName, so a v1 Electron build made after this change would also use the Serpsmith folder.

## ADR-014: Labs and AI requests use a language DataForSEO has for that country
Status: accepted (2026-11-27, user reported "Invalid Field: 'language_code'. (40501)" for amirabd.com, Bangladesh, English)
Context: The Language list is Google's full list for every location, but DataForSEO Labs and the AI-optimization APIs
(llm_mentions, ai_keyword_data) cover only ~94 countries, each in a few languages (Bangladesh: `bn` only). The 1.x app had
the same problem.
Decision: `dfs::call` checks every task sent to `/v3/dataforseo_labs/google/*`, `/v3/ai_optimization/llm_mentions/*`
and `/v3/ai_optimization/ai_keyword_data/*` against that family's free `locations_and_languages` list (cached 7 days in
the API cache, then in memory). A city or region moves to its country; an unsupported language becomes the country's main
language; a country with no data fails with a readable message. SERP, Keywords Data and other APIs are untouched.
Consequences: Results for such countries come in the supported language (Bengali for Bangladesh), not the one picked.
A deliberate difference from 1.x.

## ADR-015: Ahrefs/Semrush-style tools on DataForSEO (2.1.0)
Status: accepted (2026-11-28, user: "add important features of Ahrefs and Semrush … I will use DFS")
Context: Serpsmith already had keyword research, rank tracking, traffic analytics, backlinks, keyword and link gaps and batch
analysis. The flagship Ahrefs/Semrush features it lacked, and that DataForSEO can supply, were a site audit, a content
explorer / brand monitor, SERP history and a backlink audit.
Decision: Four tools, Rust server only (the Next.js reference backend does not get them):
- Site Audit (`tools/site_audit.rs`, On-Page API): report job posts a crawl, polls `summary/{id}` every 15 s (progress and
  live issues), then stores pages, broken links, duplicate titles/descriptions, redirect chains and non-indexable URLs as
  report items. Issues come from a fixed catalog (key, label, severity) over `page_metrics`, page checks and site checks.
  Stop = On-Page force_stop, keeping crawled pages. Running crawls resume at startup.
- Content Explorer (`tools/research.rs`, Content Analysis): search + summary + 12-month phrase trends in parallel, cached 24 h.
- SERP History (Labs historical_serps): monthly snapshots, top 20 organic + SERP features; the ADR-014 language check applies.
- Backlink Audit (Backlinks API): report job with summary, toxic referring domains and toxic links (spam score ≥ threshold)
  and broken backlinks; the UI groups broken links into pages to reclaim and builds the disavow file in the browser.
Consequences: New DataForSEO spend per use: site audit ~$0.00045/page (≈$0.006 with JavaScript rendering), content
search ~$0.08, SERP history ~$0.001, backlink audit ~$0.10–0.20. All costs land in the existing cost log.
Addendum (2.1.1, user: "users can select how many URLs they want to crawl … also crawl which - website or sitemap.xml or
robots.txt sitemap, import urls from file"): Limit per audit is free input (1–100,000) with suggested values; sources are
Website (crawl from the homepage), Robots.txt sitemap (`respect_sitemap` + `crawl_sitemap_only`), Enter sitemap URL (plus
`custom_sitemap`) and Import URLs from file. Imported lists (.txt/.csv/.xml, up to 20,000 URLs) are not crawled: each URL
is checked once with live Instant Pages (≤20 tasks and ≤5 per host per request, 8 requests in parallel, resumable), and
duplicates and the summary are computed locally, so broken-link, redirect and non-indexable lists are crawl-only.
"Include all subdomains" maps to `allow_subdomains`.

## ADR-016: The app is renamed SERP Whale
Status: accepted (2026-11-28, user: "rename the tool SERP Whale, because SERPsmith is already taken over in 2025")
Decision: Same rules as ADR-013. User-visible name SERP Whale; bundle id `app.serpwhale.desktop`; executable and MCP
server name `serpwhale`; user agents `SERPWhale/…`; installers `SERP-Whale_<version>_<arch>` (spaces replaced in CI).
Desktop data folder `<data_dir>/SERP Whale/data`, copied on first launch from `Serpsmith/data`, else `SEO Forge/data`
(the source is kept). Internal names (database file, backup salt/prefix, `SEO_FORGE_*`, crate `seo-forge-server`,
repository) are unchanged.
Also in 2.2.0: external and target="_blank" links open in the system browser. Tauri's `on_new_window` alone did not
work for the user, so the UI (desktop only, via `/api/app-info`) catches those clicks and POSTs them to `/api/open-url`,
which calls `open::that_detached` (http/https/mailto only; needs header `x-serpwhale-open: 1`, which cross-origin pages
cannot send because the server never answers CORS preflights). Headless test mode: `SEO_FORGE_DESKTOP=1`.
Site Audit shows results while crawling (pages fetched in fetch_time order each poll, other lists every minute, full
refresh at the end), character counts for titles/descriptions/H1 plus description-length checks, clickable totals.
