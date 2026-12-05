import type { NextConfig } from "next";

// Package the raw fixture records and the exported product payloads with the server functions
// that import or read them. Reviewer answer keys and the build brief are deliberately excluded.
const runtimeData = ["./fixtures/stripe/**", "./fixtures/erp/**", "./fixtures/crm/**", "./fixtures/contracts/**", "./fixtures/provisioning/**",
  "./fixtures/engineering/**", "./fixtures/procurement/**", "./fixtures/dispatch/**", "./fixtures/inputs/**", "./fixtures/variants/**", "./fixtures/experiments/**", "./data/import/**"];

const nextConfig: NextConfig = {
  outputFileTracingIncludes: { "/**": runtimeData },
  outputFileTracingExcludes: { "/**": ["./fixtures/qa/**", "./fixtures/product/**", "./Stripe-Resolve-Claude-Starter.zip", "./CLAUDE.md", "./HACKATHON-SCOPE.md"] },
  serverExternalPackages: ["pg"],
};
export default nextConfig;
