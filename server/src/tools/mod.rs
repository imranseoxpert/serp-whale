//! Tool ports (stage 2). Each module has its logic and a `router()` for its routes.

pub mod admin;
pub mod ai_visibility;
pub mod autocomplete;
pub mod automations;
pub mod competitors;
pub mod content;
pub mod gmb_tracker;
pub mod gsc;
pub mod keywords;
pub mod llm_tracker;
pub mod mcp;
pub mod nap_logs;
pub mod rank_tracker;
pub mod research;
pub mod reviews;
pub mod serp_tools;
pub mod site_audit;

use axum::Router;

type Sub = fn() -> Router;

/// (unit name for the kill switch, router)
const UNITS: &[(&str, Sub)] = &[
    ("keywords", keywords::router),
    ("autocomplete", autocomplete::router),
    ("serp_tools", serp_tools::router),
    ("competitors", competitors::router),
    ("content", content::router),
    ("nap_logs", nap_logs::router),
    ("rank_tracker", rank_tracker::router),
    ("gmb_tracker", gmb_tracker::router),
    ("llm_tracker", llm_tracker::router),
    ("reviews", reviews::router),
    ("automations", automations::router),
    ("ai_visibility", ai_visibility::router),
    ("gsc", gsc::router),
    ("admin", admin::router),
    ("mcp", mcp::router),
    ("site_audit", site_audit::router),
    ("research", research::router),
];

/// Every ported tool, each behind its kill switch (`RUST_ANYTHING_UNIT_<NAME>=original`).
pub fn router() -> Router {
    let mut r = Router::new();
    for (name, sub) in UNITS {
        if crate::unit_enabled(name) {
            r = r.merge(sub());
        }
    }
    r
}

/// Register queue handlers, scheduled runners and hooks. Called once at startup.
pub fn init() {
    serp_tools::init();
    rank_tracker::init();
    gmb_tracker::init();
    llm_tracker::init();
    reviews::init();
    automations::init();
    gsc::init();
    admin::init();
    site_audit::init();
}
