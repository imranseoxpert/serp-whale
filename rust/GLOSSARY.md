# Glossary

| Term (original) | Meaning | Rust name |
| --- | --- | --- |
| DFS / `dfs()` | One DataForSEO v3 POST with Basic auth, logged to `api_log`, optionally cached | `dfs::Client::post` |
| `dfsOne` / `dfsResults` | First task's first result / all items of the first task | `dfs::one`, `dfs::results` |
| task (queue) | `task_post` + `tasks_ready` + `task_get` flow, rows in `dfs_tasks` | `dfs::tasks` |
| collector | Handler that turns a ready queued task into rows (`registerTaskHandler`) | `dfs::tasks::Handler` |
| report | A background job row in `reports`, with `report_items`; run by `runJob` | `reports::Report`, `reports::run_job` |
| workspace | Data partition chosen by the `ws` cookie | `workspace::current` |
| settings | Key/value rows in `settings` (credentials, defaults) | `settings::get/set` |
| SERP | Normalized Google results (`normalizeSerp`) | `serp::Serp`, `serp::normalize` |
| serpCost | Price of a SERP at a given depth and mode | `metrics::serp_cost` |
| tracker | Rank / GMB / LLM / GSC tracker with snapshots | `tools::<kind>::Tracker` |
| snapshot | One run of a tracker | `Snapshot` |
| keyword list | Saved keywords with metrics (`keyword_lists`, `keywords`) | `tools::keyword_lists` |
| metric source | One of labs, google_ads, clickstream, dfs_search_volume, clickstream_bulk, bing | `keyword_metrics::Source` |
| automation | Scheduled action (`automations`, `automation_runs`) | `tools::automations` |
| scheduler | 60 s tick that runs due trackers, automations, backups, collectors | `scheduler::spawn` |
| share link | Read-only token for a report (`shared_reports`) | `tools::share` |
| team token | Login token for a team member (`team_members`) | `auth` |
| front door | The Rust app that owns the entry point and proxies the rest | `rust/app` |
