"use client";
import { Page } from "@/components/ui";
import { KeywordJobForm } from "@/components/KeywordJobForm";
import { ReportsIndex } from "@/components/Reports";
import { serpCost } from "@/lib/shared/metrics";

export default function AdsVision() {
  return (
    <Page title="Ads Vision" desc="Which Google Ads appear for each keyword, in which block (top / bottom), with advertiser domains, headlines and a SERP preview link. Aggregates advertisers across your list.">
      <KeywordJobForm endpoint="/api/ads-vision" basePath="/ads-vision" stashKey="ads-vision" device estimate={(n) => `~$${(n * serpCost(20)).toFixed(3)}`} />
      <ReportsIndex tool="ads-vision" basePath="/ads-vision" summaryCols={[{ label: "Ads found", value: (r) => String(r.summary.ads ?? "") }]} />
    </Page>
  );
}
