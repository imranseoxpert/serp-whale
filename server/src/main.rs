//! Headless SERP Whale server (`seo-forge-server`). The Tauri app embeds the same server.
//!
//! Env: PORT (default 3100), SEO_FORGE_DATA_DIR (default ./data), SEO_FORGE_STATIC_DIR (built UI),
//! SEO_FORGE_ORIGINAL_URL (Next.js server for routes not ported yet).

use std::net::SocketAddr;
use std::path::PathBuf;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3100);
    let host = std::env::var("HOSTNAME").unwrap_or_else(|_| "127.0.0.1".into());
    let cfg = seo_forge_server::Config {
        data_dir: std::env::var("SEO_FORGE_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("data")),
        static_dir: std::env::var("SEO_FORGE_STATIC_DIR")
            .ok()
            .map(PathBuf::from),
        original: std::env::var("SEO_FORGE_ORIGINAL_URL")
            .ok()
            .filter(|s| !s.is_empty()),
        embedded_ui: false,
        // Headless server: only when told it runs on the user's own machine (testing the desktop link path).
        desktop: std::env::var("SEO_FORGE_DESKTOP").as_deref() == Ok("1"),
    };
    let addr: SocketAddr = format!("{host}:{port}").parse()?;
    let bound = seo_forge_server::start(cfg, addr).await?;
    println!("SERP Whale server listening on http://{bound}");
    tokio::signal::ctrl_c().await?;
    Ok(())
}
