import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: { "/**": ["./node_modules/better-sqlite3/build/Release/*.node"] },
  serverExternalPackages: ["better-sqlite3", "cheerio", "nodemailer", "google-auth-library", "@aws-sdk/client-s3", "@modelcontextprotocol/sdk"],
  experimental: { serverActions: { bodySizeLimit: "50mb" } },
};

export default nextConfig;
