export type NavItem = { href: string; label: string; desc: string; dfs?: boolean; free?: boolean };
export type NavGroup = { label: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  { label: "Overview", items: [{ href: "/", label: "Dashboard", desc: "Balance, usage, recent reports and task health" }] },
  { label: "AI Search", items: [
    { href: "/ai-visibility", label: "AI Visibility", desc: "Share of voice in Google AI Overviews and ChatGPT vs competitors", dfs: true },
    { href: "/llm-rank-tracker", label: "LLM Rank Tracker", desc: "Track brand mentions, citations and sentiment across AI engines", dfs: true },
    { href: "/fan-out", label: "Fan-out Queries", desc: "Extract AI Mode / ChatGPT fan-out queries for a prompt", dfs: true },
    { href: "/log-analysis", label: "Log File Analysis", desc: "Googlebot, Bingbot and AI crawler activity from server logs", free: true },
  ] },
  { label: "Keywords", items: [
    { href: "/keyword-explorer", label: "Keyword Explorer", desc: "Ideas, questions, long-tail, volume, KD, CPC, intent", dfs: true },
    { href: "/bulk-keyword-metrics", label: "Bulk Keyword Metrics", desc: "Volume, CPC and difficulty for large lists from six sources", dfs: true },
    { href: "/search-intent", label: "Search Intent Bulk Check", desc: "Label keywords by informational / commercial / navigational / transactional", dfs: true },
    { href: "/saved-keywords", label: "Saved Keywords", desc: "Keyword lists with tags, metrics, CSV import and export" },
    { href: "/autocomplete", label: "Bulk Autocomplete", desc: "Google, Bing, YouTube and Amazon suggestions with modifiers", free: true },
    { href: "/paa", label: "Bulk Google PAA", desc: "People Also Ask questions across layers", dfs: true },
    { href: "/serp-clustering", label: "SERP Clustering", desc: "Group keywords by shared Google results (3 algorithms)", dfs: true },
    { href: "/semantic-clustering", label: "Semantic Clustering", desc: "Group keywords by meaning using embeddings" },
  ] },
  { label: "SERP", items: [
    { href: "/serp-extractor", label: "SERP Extractor", desc: "Extract SERPs, analyze ranking URLs and filter by competitor metrics", dfs: true },
    { href: "/serp-similarity", label: "SERP Similarity", desc: "Overlap between two keywords' results", dfs: true },
    { href: "/serp-uule", label: "SERP UULE", desc: "Google results as seen from any location", free: true },
    { href: "/ads-vision", label: "Ads Vision", desc: "Which Google Ads show for each keyword and where", dfs: true },
    { href: "/serp-history", label: "SERP History", desc: "How the top 10–20 results for a keyword changed month by month", dfs: true },
  ] },
  { label: "Competitors", items: [
    { href: "/traffic-analytics", label: "Traffic Analytics", desc: "Estimated traffic, top keywords, pages and competitors", dfs: true },
    { href: "/backlinks", label: "Backlinks Analytics", desc: "Backlinks, referring domains, anchors, new and lost", dfs: true },
    { href: "/backlink-audit", label: "Backlink Audit", desc: "Toxic domains by spam score, broken backlinks to reclaim, disavow file", dfs: true },
    { href: "/backlink-gap", label: "Backlink Gap", desc: "Domains linking to competitors but not to you", dfs: true },
    { href: "/content-gap", label: "Content Gap", desc: "Keywords competitors rank for that you don't", dfs: true },
    { href: "/bulk-analysis", label: "Bulk Analysis", desc: "Backlinks, referring domains, traffic, keywords and spam score for up to 1,000 URLs", dfs: true },
  ] },
  { label: "Technical SEO", items: [
    { href: "/site-audit", label: "Site Audit", desc: "Crawl a site: health score, errors, warnings, broken links, redirects, duplicates", dfs: true },
  ] },
  { label: "Rank Tracking", items: [
    { href: "/rank-tracker", label: "Organic Rank Tracker", desc: "Unlimited keywords, SERP features, competitors, scheduling", dfs: true },
    { href: "/gmb-tracker", label: "GMB Rank Tracker", desc: "Google Maps grid tracking with competitor insights", dfs: true },
    { href: "/gmb-groups", label: "GMB Report Groups", desc: "Aggregate multi-location Maps reports" },
    { href: "/gsc-rank-tracker", label: "GSC Rank Tracker", desc: "Free rank tracking from Search Console data", free: true },
  ] },
  { label: "Search Console", items: [
    { href: "/gsc", label: "Performance", desc: "Unlimited history, filters, pages and queries" },
    { href: "/gsc/cannibalization", label: "Cannibalization", desc: "Queries where several pages compete" },
    { href: "/gsc/indexing", label: "Indexing Dashboard", desc: "URL Inspection status for your pages" },
    { href: "/gsc/topic-clusters", label: "Topic Clusters", desc: "Group GSC queries by meaning with embeddings" },
    { href: "/gsc/seo-tests", label: "SEO Tests", desc: "Time-based, URL switch and split tests" },
    { href: "/gsc/internal-links", label: "Internal Links", desc: "Link suggestions for pages ranking 4–20 and orphan pages" },
  ] },
  { label: "Content", items: [
    { href: "/content-explorer", label: "Content Explorer", desc: "Pages mentioning any topic or brand, sentiment and trends (brand monitoring)", dfs: true },
    { href: "/content-struct", label: "Content Struct", desc: "Top-20 headings and metadata, AI outlines", dfs: true },
    { href: "/nlp", label: "NLP Text Analysis", desc: "Entities and topics from text, HTML or URLs" },
    { href: "/metadata-optimizer", label: "Metadata Optimizer", desc: "Bulk rewrite titles, descriptions and H1s with AI" },
    { href: "/check-mentions", label: "Bulk Check Mentions", desc: "Is the keyword in the title, headings, meta, body, alt?", free: true },
    { href: "/embeddings", label: "Embedding Database", desc: "Semantic vectors for clustering, gaps and linking" },
    { href: "/sitemap-extractor", label: "Sitemap Extractor", desc: "All URLs from XML, index, HTML and RSS sitemaps", free: true },
  ] },
  { label: "Local SEO", items: [
    { href: "/nap-finder", label: "N.A.P Finder", desc: "Find citations and inconsistent name/address/phone", dfs: true },
    { href: "/reviews", label: "Reviews Fetcher", desc: "Collect Google reviews on a schedule, detect missing ones", dfs: true },
  ] },
  { label: "Indexing", items: [
    { href: "/auto-indexing", label: "Auto Indexing", desc: "Google Indexing API submissions via service account" },
    { href: "/indexnow", label: "IndexNow", desc: "Bing, Yandex, Naver, Seznam, Yep" },
  ] },
  { label: "Operations", items: [
    { href: "/automations", label: "Automations", desc: "PDF export, email and webhooks when runs finish" },
    { href: "/shared-reports", label: "Client Reports", desc: "White-labeled, password-protected report links" },
    { href: "/task-monitor", label: "DataForSEO Task Monitor", desc: "Queued task health and recovery" },
    { href: "/team", label: "Team & Remote Access", desc: "Members, roles, activity and app password" },
    { href: "/backups", label: "Backups & Restore", desc: "Local folder or S3/R2 backups" },
    { href: "/mcp", label: "MCP Server", desc: "Let Claude and other agents query your data" },
    { href: "/settings", label: "Settings", desc: "DataForSEO, AI providers, NLP, Google, SMTP, WordPress" },
  ] },
];

export const ALL_TOOLS = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label })));
