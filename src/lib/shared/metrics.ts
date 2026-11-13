export type Metrics = { keyword: string; volume: number | null; cpc: number | null; kd: number | null; intent: string | null; competition: number | null; trend: { year: number; month: number; search_volume: number }[] | null; source: string };
export type MetricsSource = "labs" | "google_ads" | "clickstream" | "bing" | "dfs_search_volume" | "clickstream_bulk";

export const METRIC_SOURCES: { id: MetricsSource; name: string; note: string; pricePer1k: string }[] = [
  { id: "labs", name: "DataForSEO Labs (volume, CPC, KD, intent)", note: "Keyword overview from DataForSEO Labs: volume, CPC, difficulty, intent and 12-month trend in one call.", pricePer1k: "~$0.60 + $0.01/kw" },
  { id: "google_ads", name: "Google Ads (live)", note: "Search volume, CPC and competition straight from Google Ads. Difficulty is added from Labs.", pricePer1k: "~$0.05 + KD" },
  { id: "clickstream", name: "Clickstream-normalized", note: "DataForSEO search volume blended with clickstream data.", pricePer1k: "~$0.08" },
  { id: "dfs_search_volume", name: "DataForSEO Search Volume", note: "DataForSEO's own search-volume model.", pricePer1k: "~$0.05" },
  { id: "clickstream_bulk", name: "Clickstream bulk", note: "Bulk clickstream volume with monthly breakdown.", pricePer1k: "~$0.10" },
  { id: "bing", name: "Bing (normalized)", note: "Bing Ads search volume.", pricePer1k: "~$0.05" },
];


/** Approximate DataForSEO Google SERP price per keyword. Google SERPs are billed per page of 10 results. */
export function serpCost(depth: number, mode: "live" | "queue" | "high" = "live") {
  const perPage = mode === "live" ? 0.002 : mode === "high" ? 0.0012 : 0.0006;
  return Math.max(1, Math.ceil(depth / 10)) * perPage;
}
