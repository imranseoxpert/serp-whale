**SERP Whale 2.2.0** (formerly Serpsmith and SEO Forge).

- **New name: SERP Whale.** On first launch the app copies your existing data (projects, settings, reports) from the Serpsmith folder into the new SERP Whale folder; the old folder is left untouched. The installers are now called `SERP-Whale_…`.
- **Links open again.** In the desktop app, clicking any result URL (Site Audit, Content Explorer, backlinks, SERPs…) now opens it in your default browser. Before, those clicks did nothing.
- **Site Audit while crawling:** pages, issues, duplicates, broken links, redirects and non-indexable URLs appear as the crawl runs, and every issue can be opened before it finishes.
- **Character counts:** the page list shows the length of every title, meta description and H1 (highlighted outside 30–65 and 70–160 characters), with new checks for meta descriptions that are too long or too short.
- **Clickable totals:** Errors, Warnings and Notices open that list, Links opens broken links, Pages crawled opens the page list, and every issue count opens the affected pages.

---

**2.1.1: Site Audit crawl options.** Choose how many pages to audit (type any number up to 100,000, or pick 100, 200, 500, 1,000, 5,000, 10,000, 15,000, 20,000 or 100,000) and what to crawl: the **Website** from its homepage, the **Robots.txt sitemap**, a **sitemap URL** you enter, or **URLs imported from a file** (.txt, .csv or a sitemap .xml, up to 20,000). Imported URLs are checked one by one without crawling, in seconds. Audits can include all subdomains.

---

**Serpsmith 2.1.0 adds four Ahrefs/Semrush-style tools**, all powered by your DataForSEO account:

- **Site Audit** (Technical SEO): crawl up to 10,000 pages and get a health score plus errors, warnings and notices: broken links, 4xx/5xx pages, duplicate titles and descriptions, missing tags, redirect chains, slow and non-indexable pages, sitemap/robots/HTTPS checks. Click an issue to see the affected pages. Optional JavaScript rendering. About $0.045 per 100 pages.
- **Content Explorer** (Content): find pages that mention any topic or brand, with sentiment, a 12-month mention trend and the top domains. Use exact phrase for brand monitoring. About $0.08 per search.
- **SERP History** (SERP): how Google's top 20 for a keyword changed month by month, with a position chart per domain and the SERP features of each snapshot. About $0.001.
- **Backlink Audit** (Competitors): toxic referring domains and links by spam score, broken backlinks grouped into pages to reclaim, and a ready-to-upload Google disavow file. About $0.10–0.20 per audit.

Also in this release, from 2.0.2: the app no longer goes blank after switching pages, Traffic Analytics works on the first Analyze, and a crash inside one page shows an error with a Reload button.

---

**2.0.2 fixes the app going blank.** In 2.0.0 and 2.0.1, moving from one page to another could crash the whole window (newer WebKit and Chromium return a promise from `scrollTo`, and the app's page-change handler passed it to React as a cleanup function). Traffic Analytics also failed on the first **Analyze** with "null is not an object (evaluating 'e.target')". Both are fixed, and a crash inside one page now shows the error with a Reload button instead of a blank window. Every tool page and saved report was opened in the browser after the fix with no errors.

**2.0.1 fixes "Invalid Field: 'language_code'. (40501)".** DataForSEO's Labs and AI data (Traffic Analytics, competitors, ranked keywords, AI Visibility, LLM mentions) exist for about 94 countries, each in one or a few languages: Bangladesh, for example, has Bengali only. Picking another language, such as English, made those tools fail. They now use a language DataForSEO has for the country (and a city's country), or say plainly when a country has no data. Google SERP and keyword tools still use exactly the language you pick. If an AI Visibility run failed this way, run it again; the failed run was not charged.

---

Serpsmith 2.0 (formerly SEO Forge) was rebuilt in Rust with Tauri.

- **Much lighter:** the installers are a few MB instead of about 135 MB, and the app uses roughly 100 MB of memory.
- **Same features:** every tool and API was ported to Rust and checked against the 1.x responses.
- **New look:** light, dark and system themes, a collapsible sidebar, breadcrumbs and a ⌘K / Ctrl+K tool search.
- **Fix:** scheduled LLM tracker and review runs now happen (they never ran in 1.x).
- **Your data moves with you:** on first launch, the app copies your existing SEO Forge data folder into the new Serpsmith folder. The old folder is left untouched.

**Downloads:** the `aarch64` DMG is for Apple Silicon Macs, the `x64` DMG for Intel Macs, and the `x64-setup.exe` for Windows.

The builds are not code-signed. On Mac, right-click the app and choose **Open** the first time, or run `xattr -dr com.apple.quarantine "/Applications/SERP Whale.app"`. On Windows, choose **More info → Run anyway** in SmartScreen. Windows installs Microsoft's WebView2 runtime if it is missing.
