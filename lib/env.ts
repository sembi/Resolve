/** Server-only configuration. Values are never returned to the browser; only presence/shape checks are. */
/** Trim whitespace and surrounding quotes that often sneak in when pasting into a dashboard. */
const clean = (v: string | undefined) => (v ?? "").trim().replace(/^["']|["']$/g, "").trim();

export const env = {
  stripeKey: () => clean(process.env.STRIPE_SECRET_KEY),
  expectedAccount: () => clean(process.env.STRIPE_EXPECTED_ACCOUNT_ID),
  webhookSecret: () => clean(process.env.STRIPE_WEBHOOK_SECRET),
  openaiKey: () => process.env.OPENAI_API_KEY ?? "",
  openaiModel: () => process.env.OPENAI_MODEL || "gpt-4.1-mini",
  adminSecret: () => process.env.DEMO_ADMIN_SECRET ?? "",
  databaseUrl: () => process.env.DATABASE_URL || process.env.POSTGRES_URL || "",
};

export type KeyKind = "secret_test" | "restricted_test" | "live" | "missing" | "unrecognized";
export function stripeKeyKind(k = env.stripeKey()): KeyKind {
  if (!k) return "missing";
  if (k.startsWith("sk_test_")) return "secret_test";
  if (k.startsWith("rk_test_")) return "restricted_test";
  if (k.startsWith("sk_live_") || k.startsWith("rk_live_")) return "live";
  return "unrecognized";
}

export function configSummary() {
  const kind = stripeKeyKind();
  return {
    DATABASE_URL: !!env.databaseUrl(),
    DEMO_ADMIN_SECRET: env.adminSecret().length >= 12 ? "set" : env.adminSecret() ? "too short (min 12 chars)" : "missing",
    STRIPE_SECRET_KEY: kind,
    STRIPE_EXPECTED_ACCOUNT_ID: /^acct_[A-Za-z0-9]+$/.test(env.expectedAccount()) ? "set" : env.expectedAccount() ? "invalid format" : "missing",
    STRIPE_WEBHOOK_SECRET: env.webhookSecret().startsWith("whsec_") ? "set" : env.webhookSecret() ? "invalid format" : "missing",
    OPENAI_API_KEY: !!env.openaiKey(),
    OPENAI_MODEL: env.openaiModel(),
  };
}
