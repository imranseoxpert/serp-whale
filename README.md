# SERP Whale

A local-first SEO toolkit modeled on SEO Utils (seoutils.app), formerly called SEO Forge. It runs on your machine as a small Rust app (Tauri desktop shell, axum server, React UI), stores everything in a local SQLite file, and uses **your own DataForSEO account** for SERP, keyword, backlink, traffic, Maps, reviews and AI-search data. Every DataForSEO call is logged with its cost, cached when possible, and queued tasks are tracked so paid results are never lost.

## Quick start

Download the installer for your computer from the latest [GitHub release](../../releases/latest), or build it yourself:

```bash
npm install
npm run tauri build -- --bundles dmg    # Mac: target/release/bundle/dmg/SERP Whale_<version>_<arch>.dmg
npm run tauri build -- --bundles nsis   # Windows: target/release/bundle/nsis/SERP Whale_<version>_x64-setup.exe
```

Building needs Node 22 and Rust (rustup.rs). For development, run the server and the UI separately:

```bash
PORT=3100 cargo run -p seo-forge-server   # API on http://localhost:3100 (data in ./data)
npx vite                                  # UI on http://localhost:5173, proxies /api to :3100
```

1. Open **Settings → Data source** and enter your DataForSEO API login and password (app.dataforseo.com → API Access). Use **Test connection**.
2. Optional keys in Settings: OpenAI / Anthropic / Gemini / OpenRouter / Ollama (outlines, metadata, embeddings, AI explanations), Google NLP / TextRazor / Dandelion (entities, sentiment), Google Places, a Google service-account JSON (Search Console, Indexing API, GA4), SMTP, WordPress, IndexNow, S3/R2 backups.
3. Headless server: `cargo build --release -p seo-forge-server` gives one binary. Set `SEO_FORGE_DATA_DIR` for the data folder and `SEO_FORGE_STATIC_DIR=ui/dist` (after `npx vite build`) to serve the UI.

Free tools work without DataForSEO: Bulk Autocomplete, Sitemap Extractor, Bulk Check Mentions, Log File Analysis, SERP UULE, NLP (built-in extractor), all Search Console / GA4 tools, IndexNow, Auto Indexing.

## Feature map

| Area | Tools |
|---|---|
| AI search | AI Visibility (AI Overviews + ChatGPT share of voice, rival wins, citations, client report), LLM Rank Tracker (AI Overview, AI Mode, ChatGPT ± web search, Gemini, Perplexity, Claude; visibility, position, sentiment, competitors, citations), Fan-out Queries, Log File Analysis (Googlebot, Bingbot, 15+ AI crawlers, robots.txt compliance, stale & out-of-sitemap pages) |
| Keywords | Keyword Explorer (Google/Bing, suggestions, related, ideas, questions, long-tail), Bulk Keyword Metrics (6 sources), Search Intent, Saved Keywords (lists, tags, CSV mapping), Bulk Autocomplete (Google, Bing, YouTube, Amazon, a–z, questions, `*` wildcards, AI seeds), Bulk PAA (1–4 layers), SERP Clustering (Default / Strict / Balanced Strict, threshold 3–7, word-order twins, live or queued, re-cluster free, distribute new keywords), Semantic Clustering (embeddings, OpenAI or local Ollama) |
| SERP | SERP Extractor (+ PR/DR/backlinks/RD/traffic analysis and range filters), SERP Similarity, SERP UULE, Ads Vision, SERP History (top 20 and SERP features month by month) |
| Competitors | Traffic Analytics, Backlinks Analytics (25 filters, new/lost, anchors, pages, competitors), Backlink Audit (toxic domains and links by spam score, broken backlinks to reclaim, disavow file), Backlink Gap, Content Gap, Bulk Analysis (up to 1,000 targets) |
| Technical SEO | Site Audit (crawl up to 100,000 pages from the homepage, the robots.txt sitemap or any sitemap URL, or check an imported URL list; health score, errors/warnings/notices, broken links, duplicate titles and descriptions, redirect chains, non-indexable pages, JavaScript rendering) |
| Rank tracking | Organic Rank Tracker (Google/Bing, desktop/mobile, live or queue, SERP features, Local Pack, PAA citations, pixels from top, competitors, weights, partial scans, schedules, pages, distribution, competitor discovery, fluctuation, insights, annotations, CSV and printable report), GMB Rank Tracker (square/circle/polygon grids, ARP/ATRP/SoLV, competitors, bird's-eye, progress & compare maps), GMB Report Groups, GSC Rank Tracker (free) |
| Search Console | Performance with unlimited local history, regex + AI filters, comparisons, annotations, Google update markers, GA4 overlay; Cannibalization; Indexing dashboard (URL Inspection + sitemaps); Topic Clusters; SEO Tests (time, URL switch, split); Internal Links (suggestions, orphans, apply/revert in WordPress) |
| Content | Content Explorer (pages mentioning any topic or brand, sentiment, 12-month trend, top domains: brand monitoring), Content Struct (top-20 headings/meta/content, outline builder, AI outlines, DOCX export, manual HTML), NLP Text Analysis, Bulk Metadata Optimizer (AI rewrite, apply/revert in WordPress), Bulk Check Mentions, Embedding Database, Sitemap Extractor |
| Local SEO | N.A.P Finder (placeholder search lists, exclusions, multi-phone), Google Reviews Fetcher (snapshots, new/missing/reinstated, alerts) |
| Indexing | Auto Indexing (Google Indexing API), IndexNow (Bing, Yandex, Naver, Seznam, Yep) |
| Operations | Workspaces (⌘1–⌘9, move records), Automations (email, webhook, report export with retries and history), white-label client report links (password, logo, embed), DataForSEO Task Monitor, Team (roles, tokens, activity, spend), app-password login, Backups & Restore (local or S3/R2, encrypted), MCP server at `/api/mcp` (22 tools for Claude Desktop/Code, Cursor, n8n) |

## Notes

- Scheduled runs (trackers, reviews, GSC sync, backups) and queued-task collection happen while the server is running, once a minute.
- Own-IP / proxy SERP scraping is best-effort HTML parsing. DataForSEO is the reliable path.
- To use it from other devices, set an app password (Settings → Remote access), then expose the server with Cloudflare Tunnel, Tailscale or a reverse proxy. Team members sign in at `/login` with their token.

## Desktop app (Mac & Windows)

The desktop app is a single Rust binary: it starts the server on a free local port, with the UI built in, and opens a native window (WebKit on Mac, WebView2 on Windows). It keeps its database in your user data folder: `~/Library/Application Support/SERP Whale/data` on Mac, `%APPDATA%\SERP Whale\data` on Windows. On first launch it copies the data of an earlier SEO Forge install from the `SEO Forge` folder next to it; the old folder is left as it was. Links to other sites open in your browser.

Pushing a tag such as `v2.0.0` runs `.github/workflows/desktop.yml`, which builds the Mac (Apple Silicon and Intel) and Windows installers on GitHub's runners and attaches them to that tag's GitHub release, with `.github/release-notes.md` as the notes. You can also run it by hand from the Actions tab (Desktop builds → Run workflow); the installers then appear as downloadable artifacts.

The builds are not code-signed. On Mac, right-click the app and choose **Open** the first time (or run `xattr -dr com.apple.quarantine "/Applications/SERP Whale.app"`). On Windows, choose **More info → Run anyway** in SmartScreen.

The 1.x Electron + Next.js version is still in the repository (`npm run dev`, `npm run dist:mac`) as the reference the Rust port was checked against; `rust/` holds the port's decisions, map and parity scripts.
