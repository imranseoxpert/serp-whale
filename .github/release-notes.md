**2.0.1 fixes "Invalid Field: 'language_code'. (40501)".** DataForSEO's Labs and AI data (Traffic Analytics, competitors, ranked keywords, AI Visibility, LLM mentions) exist for about 94 countries, each in one or a few languages: Bangladesh, for example, has Bengali only. Picking another language, such as English, made those tools fail. They now use a language DataForSEO has for the country (and a city's country), or say plainly when a country has no data. Google SERP and keyword tools still use exactly the language you pick. If an AI Visibility run failed this way, run it again; the failed run was not charged.

---

Serpsmith 2.0 (formerly SEO Forge) was rebuilt in Rust with Tauri.

- **Much lighter:** the installers are a few MB instead of about 135 MB, and the app uses roughly 100 MB of memory.
- **Same features:** every tool and API was ported to Rust and checked against the 1.x responses.
- **New look:** light, dark and system themes, a collapsible sidebar, breadcrumbs and a ⌘K / Ctrl+K tool search.
- **Fix:** scheduled LLM tracker and review runs now happen (they never ran in 1.x).
- **Your data moves with you:** on first launch, the app copies your existing SEO Forge data folder into the new Serpsmith folder. The old folder is left untouched.

**Downloads:** the `aarch64` DMG is for Apple Silicon Macs, the `x64` DMG for Intel Macs, and the `x64-setup.exe` for Windows.

The builds are not code-signed. On Mac, right-click the app and choose **Open** the first time, or run `xattr -dr com.apple.quarantine /Applications/Serpsmith.app`. On Windows, choose **More info → Run anyway** in SmartScreen. Windows installs Microsoft's WebView2 runtime if it is missing.
