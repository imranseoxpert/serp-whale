//! Port of src/lib/scrape.ts: fetch a page and extract title, meta, headings, text, images, links.

use scraper::{ElementRef, Html, Node, Selector};
use serde_json::{Value, json};
use std::time::Duration;

const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const STRIP: &[&str] = &[
    "script", "style", "noscript", "svg", "nav", "footer", "header", "aside", "form",
];

fn sel(s: &str) -> Selector {
    // INFALLIBLE: only static selectors are passed.
    Selector::parse(s).expect("static selector")
}

/// JS `/\s+/g` → " " (Unicode spaces plus BOM).
pub fn squash(s: &str) -> String {
    s.split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// JS `s.replace(/\s+/g, " ")` (no trim).
pub fn squash_keep(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut ws = false;
    for c in s.chars() {
        if c.is_whitespace() || c == '\u{feff}' {
            if !ws {
                out.push(' ');
            }
            ws = true;
        } else {
            out.push(c);
            ws = false;
        }
    }
    out
}

pub fn text_of(el: ElementRef<'_>) -> String {
    el.text().collect::<String>()
}

/// Text of `el`, skipping elements the original removes before reading text.
fn text_without_chrome(el: ElementRef<'_>, out: &mut String) {
    for child in el.children() {
        match child.value() {
            Node::Text(t) => out.push_str(t),
            Node::Element(e) if !STRIP.contains(&e.name()) => {
                if let Some(c) = ElementRef::wrap(child) {
                    text_without_chrome(c, out);
                }
            }
            _ => {}
        }
    }
}

fn inside_stripped(el: ElementRef<'_>) -> bool {
    el.ancestors().any(|a| {
        a.value()
            .as_element()
            .is_some_and(|e| STRIP.contains(&e.name()))
    })
}

pub fn parse_html(url: &str, html: &str) -> Value {
    let doc = Html::parse_document(html);
    let title = doc
        .select(&sel("title"))
        .next()
        .map(|t| text_of(t).trim().to_string())
        .unwrap_or_default();
    let description = doc
        .select(&sel(r#"meta[name="description"]"#))
        .next()
        .and_then(|m| m.value().attr("content"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let canonical = doc
        .select(&sel(r#"link[rel="canonical"]"#))
        .next()
        .and_then(|m| m.value().attr("href"))
        .map(str::to_string);
    let robots = doc
        .select(&sel(r#"meta[name="robots"]"#))
        .next()
        .and_then(|m| m.value().attr("content"))
        .map(str::to_string);
    let mut headings = Vec::new();
    for h in doc.select(&sel("h1,h2,h3,h4,h5,h6")) {
        let t = squash(&text_of(h));
        if !t.is_empty() {
            let level: i64 = h.value().name()[1..].parse().unwrap_or(0);
            headings.push(json!({ "level": level, "text": t }));
        }
    }
    let images: Vec<Value> = doc
        .select(&sel("img"))
        .map(|i| json!({ "src": i.value().attr("src").unwrap_or(""), "alt": i.value().attr("alt").unwrap_or("").trim() }))
        .collect();
    let base = url::Url::parse(url).ok();
    let mut links = Vec::new();
    for a in doc.select(&sel("a[href]")) {
        let href = a.value().attr("href").unwrap_or("");
        let joined = match &base {
            Some(b) => b.join(href).ok(),
            None => url::Url::parse(href).ok(),
        };
        if let Some(u) = joined {
            links.push(json!(u.to_string()));
        }
    }
    let main = doc
        .select(&sel("main, article, [role=main]"))
        .find(|m| !inside_stripped(*m));
    let root = main.or_else(|| doc.select(&sel("body")).next());
    let mut raw = String::new();
    if let Some(r) = root {
        text_without_chrome(r, &mut raw);
    }
    let text = squash(&raw);
    let word_count = text.split_whitespace().count();
    let h1: Vec<Value> = headings
        .iter()
        .filter(|h| h["level"] == 1)
        .map(|h| h["text"].clone())
        .collect();
    json!({
        "url": url, "status": 200, "title": title, "description": description, "h1": h1, "headings": headings,
        "text": text, "wordCount": word_count, "images": images, "links": links, "canonical": canonical, "robots": robots,
    })
}

pub fn client() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(UA)
            .build()
            // INFALLIBLE: fixed options.
            .expect("client")
    })
}

/// `fetchPage(url, {keepHtml, timeoutMs})`: never fails; errors land in `error`.
pub async fn fetch_page(url: &str, keep_html: bool, timeout_ms: Option<u64>) -> Value {
    let full = if url.starts_with("http") {
        url.to_string()
    } else {
        format!("https://{url}")
    };
    let res = async {
        let r = client()
            .get(&full)
            .header("accept", "text/html,application/xhtml+xml")
            .timeout(Duration::from_millis(timeout_ms.unwrap_or(20000)))
            .send()
            .await?;
        let status = r.status().as_u16();
        let html = r.text().await?;
        let head: String = html.chars().take(4000).collect::<String>().to_lowercase();
        if (head.contains("cf-browser-verification")
            || head.contains("just a moment")
            || head.contains("captcha"))
            && status >= 400
        {
            anyhow::bail!(
                "Blocked by site protection (Cloudflare/CAPTCHA). Paste the HTML manually."
            );
        }
        Ok::<_, anyhow::Error>((status, html))
    }
    .await;
    match res {
        Ok((status, html)) => {
            let mut v = parse_html(url, &html);
            v["status"] = json!(status);
            if keep_html {
                v["html"] = json!(html);
            }
            v
        }
        Err(e) => json!({
            "url": url, "status": 0, "title": "", "description": "", "h1": [], "headings": [], "text": "", "wordCount": 0,
            "images": [], "links": [], "canonical": null, "robots": null, "error": e.to_string(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_page() {
        let html = r#"<html><head><title> T </title><meta name="description" content=" D "></head>
            <body><nav>menu</nav><h1>Big  <b>Title</b></h1><main><p>Hello   world</p><script>x()</script></main>
            <a href="/a">a</a><img src="i.png" alt=" pic "></body></html>"#;
        let v = parse_html("https://ex.com/p", html);
        assert_eq!(v["title"], "T");
        assert_eq!(v["h1"], json!(["Big Title"]));
        assert_eq!(v["text"], "Hello world");
        assert_eq!(v["wordCount"], 2);
        assert_eq!(v["links"], json!(["https://ex.com/a"]));
        assert_eq!(v["images"][0]["alt"], "pic");
    }
}
