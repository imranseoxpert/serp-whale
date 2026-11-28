# Handoff (2026-11-27, checkpoint 3 reached: Vite UI + Tauri app + redesign; app renamed Serpsmith)

Load the `rust-anything` skill (whole-app.md). Read [MAP.md](MAP.md), [DECISIONS.md](DECISIONS.md) (ADR-001…015), [GLOSSARY.md](GLOSSARY.md).
Branch `tauri`, nothing committed. Crate `server/` (seo-forge-server). `cargo test -q` in `server/`.

## Stage 2 status
Ported + parity-checked against the original (all match; see rust/parity/*.jsonl, compare.py, jobs.py, writes.py, actions1.py):
- shared libs: js.rs (JS semantics: ??, String(), Number(), to_fixed exact), serp, keyword_metrics, cluster, scrape, google, gmb_grid
- tools/keywords.rs (keyword-explorer, keyword-lists, bulk-keyword-metrics, search-intent, ai/*)
- tools/autocomplete.rs (autocomplete, paa); tools/serp_tools.rs (serp, serp-similarity, serp-uule, serp-clustering, semantic-clustering, serp-extractor, ads-vision)
- tools/competitors.rs (traffic-analytics, backlinks, backlink-gap, content-gap, bulk-analysis)
- tools/content.rs (content-struct, check-mentions, metadata-optimizer, nlp, sitemap-extractor, embeddings, proxy-text, wordpress/link, indexnow, indexing-log)
- tools/nap_logs.rs (nap-finder, log-analysis)
- tools/rank_tracker.rs, gmb_tracker.rs (+gmb-groups), llm_tracker.rs, reviews.rs, automations.rs: compiled, parity 28/28 on stored data
  (live-run diffs are fresh-SERP noise). tools/ai_visibility.rs (+fan-out), tools/gsc.rs (gsc/*, ga4, service-accounts; SQL REGEXP registered in db.rs): compiled, parity not yet run.
- Original bug kept on purpose (ask user at checkpoint 2): scheduler query for schedule_hour throws on llm_trackers /
  review_fetchers (no such column) → that tick ends early; scheduled LLM/review runs never happen.

## Stage 3 progress (UI + Tauri)
- ADR-012 scheduler fix done (server/src/scheduler.rs).
- Vite SPA DONE: vite.config.ts (root ui/, aliases next/link|navigation|dynamic → ui/shims/*, @ → src), ui/index.html,
  ui/main.tsx (routes from import.meta.glob src/app/**/page.tsx; layout rebuilt client-side; fulfilled-promise params
  for use(params); router.refresh = remount). `npx vite build` → ui/dist (1.6 MB). React upgraded to 19.3 for
  react-router 8. globals.css got `@source "../"`; vite ignores Next's postcss config.
- Verified in the browser on the Rust server alone (SEO_FORGE_STATIC_DIR=ui/dist, launch config seo-forge-rust):
  dashboard, rank tracker detail, GMB map all render with live data.
- Tauri shell DONE: src-tauri/ (tauri 2.12, plugins opener + single-instance). Server feature `embed-ui` bakes ui/dist
  into the binary (rust-embed); main.rs starts it on 127.0.0.1:0 with data dir <data_dir>/Serpsmith/data (copied once
  from <data_dir>/SEO Forge/data, ADR-013), opens window, external links → system browser. `cargo tauri build --bundles app` → 12 MB .app; launched,
  opened the user's existing Electron DB, API + deep links OK, ~102 MB RSS. beforeBuildCommand = npx vite build.
- Redesign DONE (ADR-003): CSS-variable tokens + light/dark/system theme (pre-paint script in ui/index.html; dark remaps
  gray/slate/tint scales so all pages adapt), Sidebar (group icons, active bar, collapsible icon rail), TopBar (breadcrumb,
  theme toggle, ⌘K palette with arrow-key selection), ui.tsx Page/Card/Stat polish. Checked in the browser: dashboard
  light + dark, rank tracker dark, palette filter + selection, rail collapse/expand.
- Rename DONE (ADR-013): Serpsmith everywhere user-visible; crate src-tauri is `serpsmith`; .app is 12 MB; verified the
  first-launch copy from the SEO Forge folder and a second launch.
- NEXT (stage 4, after the user's go-ahead): desktop.yml → Tauri builds (macOS arm64 + x64, Windows x64 NSIS), README
  desktop section for Tauri, commit on `tauri`, push, release v2.0.0. Ask before renaming the GitHub repo or removing Electron.

## Rules learned (also in ADRs)
- Use js::to_fixed / fixed_num for every toFixed (Rust rounds ties to even). serde_json has float_roundtrip (ADR-011).
- Missing body key ≠ null: use Req::b_num / b_or / b_nn and js::put for JS-undefined fields.
- Google goto-link resolution is throttled by Google: compare.py treats unresolved goto URLs as noise.
- Effects must use block bodies: `window.scrollTo` returns a Promise in current WebKit/Chromium, and an arrow-bodied
  effect hands it to React as cleanup, which unmounted the whole app on navigation (fixed in 2.0.2, ui/main.tsx).
- Test the UI, not only the API: launch config `seo-forge-ui` (Vite dev, StrictMode) proxies /api to the Rust server on
  :3100. Sweep = click every sidebar link and every saved-report link with a fetch/error recorder installed in the page;
  then drive the main form of a changed tool with a real click. Pages are wrapped in PageBoundary (shows the error).
