# Port map

Goal: SERP Whale (formerly SEO Forge, ADR-013) as one Rust + Tauri binary (axum server + React UI built by Vite), matching the
Next.js app's `/api/*` behavior. Branch `tauri`. The original stays as reference.

Decisions: [DECISIONS.md](DECISIONS.md), ADR-001 to ADR-016. Terms: [GLOSSARY.md](GLOSSARY.md).
Measured state: `rust-anything map --write` → `PORT_MAP.md`.

## Stage 1: Rust core (checkpoint 1)

| Unit | Original | State |
| --- | --- | --- |
| front door (axum + static + fallback proxy + login gate) | electron/main.cjs, src/middleware.ts | done 2026-11-27 |
| Tauri window shell | electron/main.cjs | open (stage 3) |
| db (schema, open, data dir) | src/lib/db.ts | done 2026-11-27 |
| util | src/lib/util.ts | done 2026-11-27 (shared/* constants come with their tools) |
| settings, workspace, auth, ai | src/lib/settings.ts, workspace.ts, ai.ts, api/auth | done 2026-11-27 |
| dataforseo client + tasks + locations | src/lib/dataforseo.ts | done 2026-11-27 |
| reports engine | src/lib/reports.ts | done 2026-11-27 (report_done → automations hook: `reports::set_on_done`, wire in stage 2) |
| scheduler | src/lib/scheduler.ts | done 2026-11-27 (tools register via `scheduler::register_tracker/register_job`) |
| core routes: auth, workspaces(+move), settings(+test, defaults), locations, languages, reports(+[id]), task-monitor, dashboard, annotations | src/app/api/* | done 2026-11-27 |

Checkpoint 1 results: `cargo clippy -D warnings` clean, 5 unit tests pass, parity 26/26 GET+error cases
(`rust/parity/compare.py rust/parity/core-get.jsonl`) and all write checks (`rust/parity/writes.py`) match
the original on the shared database. Release binary 5.0 MB.

## Stage 2: tools and routes (checkpoint 2) — done 2026-11-27

All 56 route folders of src/app/api are answered by Rust (`server/src/tools/*.rs`, one `router()` per module,
kill switch `RUST_ANYTHING_UNIT_<NAME>=original`). Fallback rate: 0% (165 requests answered with the
original stopped). Parity: 126/126 recorded cases match (rust/parity/*.jsonl via compare.py), plus report jobs
(jobs.py), write/action flows (writes.py, actions1.py, trackers_flow.py), log upload and backup encryption
(Node-encrypted SFENC1 file decrypts in a Rust test). 22 unit tests, clippy -D warnings clean. Release binary 8.6 MB.

Known differences (need the user's decision or are intentional):
- MCP auth: the original accepted `Bearer undefined` when an app password was set; Rust rejects it (security).
- Scheduler: the original's `schedule_hour` query throws for llm_trackers / review_fetchers (no such column) and
  ends the tick, so scheduled LLM/review runs never happen. Fixed in Rust per ADR-012.
- Noise only: Google throttles goto-link resolution; live SERPs (cacheSec 0) differ minute to minute.

## Stage 3: UI (checkpoint 3)

Vite SPA with Next shims (open), then the redesign (open).

## Stage 4: release (checkpoint 4)

Tauri bundles for macOS arm64/x64 and Windows x64, CI, v2.0.0 (open).

## Out of scope

Electron packaging scripts (replaced). Code signing and auto-update (ADR-009).

## Open questions

None.
