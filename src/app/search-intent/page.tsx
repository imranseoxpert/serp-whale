"use client";
import { Page } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";

export default function SearchIntent() {
  return (
    <Page title="Search Intent Bulk Check" desc="Label keywords as informational, navigational, commercial or transactional with probabilities and secondary intents. $0.0001 per keyword via DataForSEO Labs.">
      <KeywordJobForm endpoint="/api/search-intent" basePath="/search-intent" stashKey="search-intent" countriesOnly estimate={(n) => `~$${(n * 0.0001).toFixed(4)}`} />
      <ReportsIndex tool="search-intent" basePath="/search-intent" summaryCols={[{ label: "Breakdown", value: (r) => Object.entries(r.summary).map(([k, v]) => `${k}: ${v}`).join(" · ") }]} />
    </Page>
  );
}
