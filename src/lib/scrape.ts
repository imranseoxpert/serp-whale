import * as cheerio from "cheerio";

export type PageData = { url: string; status: number; title: string; description: string; h1: string[]; headings: { level: number; text: string }[]; text: string; wordCount: number; images: { src: string; alt: string }[]; links: string[]; canonical: string | null; robots: string | null; html?: string; error?: string };

export async function fetchPage(url: string, o: { keepHtml?: boolean; timeoutMs?: number } = {}): Promise<PageData> {
  const base: PageData = { url, status: 0, title: "", description: "", h1: [], headings: [], text: "", wordCount: 0, images: [], links: [], canonical: null, robots: null };
  try {
    const r = await fetch(url.startsWith("http") ? url : "https://" + url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", accept: "text/html,application/xhtml+xml" }, redirect: "follow", signal: AbortSignal.timeout(o.timeoutMs ?? 20000) });
    base.status = r.status;
    const html = await r.text();
    if (/cf-browser-verification|just a moment|captcha/i.test(html.slice(0, 4000)) && r.status >= 400) throw new Error("Blocked by site protection (Cloudflare/CAPTCHA). Paste the HTML manually.");
    return { ...parseHtml(url, html), status: r.status, html: o.keepHtml ? html : undefined };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

export function parseHtml(url: string, html: string): PageData {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim();
  const description = $('meta[name="description"]').attr("content")?.trim() ?? "";
  const canonical = $('link[rel="canonical"]').attr("href") ?? null;
  const robots = $('meta[name="robots"]').attr("content") ?? null;
  const headings: { level: number; text: string }[] = [];
  $("h1,h2,h3,h4,h5,h6").each((_, el) => { const t = $(el).text().replace(/\s+/g, " ").trim(); if (t) headings.push({ level: Number(el.tagName.slice(1)), text: t }); });
  const images: { src: string; alt: string }[] = [];
  $("img").each((_, el) => { images.push({ src: $(el).attr("src") ?? "", alt: ($(el).attr("alt") ?? "").trim() }); });
  const links: string[] = [];
  $("a[href]").each((_, el) => { try { links.push(new URL($(el).attr("href")!, url).href); } catch {} });
  $("script,style,noscript,svg,nav,footer,header,aside,form").remove();
  const main = $("main, article, [role=main]").first();
  const text = (main.length ? main.text() : $("body").text()).replace(/\s+/g, " ").trim();
  return { url, status: 200, title, description, h1: headings.filter((h) => h.level === 1).map((h) => h.text), headings, text, wordCount: text.split(/\s+/).filter(Boolean).length, images, links, canonical, robots };
}
