// SERP Whale desktop app (ADR-001): one binary. Starts the Rust server (UI embedded) on a free local port,
// keeps data in <data_dir>/SERP Whale/data (ADR-007, ADR-013, ADR-016), and opens the window on it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

fn copy_dir(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let root = app.path().data_dir()?;
            let data_dir = root.join("SERP Whale").join("data");
            // ADR-013/016: the first launch after a rename copies the newest earlier data folder across (it stays).
            if !data_dir.exists()
                && let Some(legacy) = ["Serpsmith", "SEO Forge"]
                    .iter()
                    .map(|n| root.join(n).join("data"))
                    .find(|d| d.join("seo-forge.sqlite").exists())
            {
                copy_dir(&legacy, &data_dir)?;
            }
            let cfg = seo_forge_server::Config {
                data_dir,
                static_dir: None,
                original: None,
                embedded_ui: true,
                desktop: true,
            };
            let addr = tauri::async_runtime::block_on(seo_forge_server::start(
                cfg,
                "127.0.0.1:0".parse()?,
            ))?;
            let base = format!("http://{addr}");
            let handle = app.handle().clone();
            let popup = app.handle().clone();
            let origin = base.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(base.parse()?))
                .title("SERP Whale")
                .inner_size(1440.0, 920.0)
                .min_inner_size(1024.0, 640.0)
                .on_navigation(move |url| {
                    // Keep the app inside the window; everything else opens in the system browser.
                    if url.as_str().starts_with(&origin) {
                        return true;
                    }
                    let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                    false
                })
                // Links with target="_blank" (every result URL in the tools) ask for a new window, which the
                // webview drops on its own: open them in the system browser instead.
                .on_new_window(move |url, _features| {
                    if matches!(url.scheme(), "http" | "https" | "mailto") {
                        let _ = popup.opener().open_url(url.as_str(), None::<&str>);
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running SERP Whale");
}
