import { configSummary } from "@/lib/env";
import { operator } from "@/lib/http";
import { dbConfigured, getState, q } from "@/lib/db/pool";
import { datasetVersion, importCounts } from "@/lib/db/importer";
import { SCHEMA_VERSION } from "@/lib/db/schema";
import { SOURCES } from "@/lib/sources/catalog";
import { getPrep } from "@/lib/stripe/prepare";
import { listCases } from "@/lib/cases";
import { getObject } from "@/lib/stripe/client";

export const dynamic = "force-dynamic";
export const GET = operator(async () => {
  const config = configSummary();
  const out: Record<string, unknown> = { config, sources: SOURCES.map((s) => ({ name: s.name, label: s.label })) };
  if (!dbConfigured()) return { ...out, db: { connected: false, error: "DATABASE_URL not set" } };
  try {
    const meta = await q<{ version: number }>("SELECT version FROM schema_meta WHERE id=1").catch(() => []);
    out.db = { connected: true, schema_version: meta[0]?.version ?? null, expected_version: SCHEMA_VERSION };
    out.dataset = { packaged: datasetVersion() };
  } catch (e) {
    out.db = { connected: false, error: (e as Error).message };
    return out;
  }
  // Reads that depend on the current schema run only once it is migrated, and a failure here never hides the
  // database as "not connected" (that would disable the migrate button that fixes it).
  const current = Number((out.db as { schema_version: number | null }).schema_version ?? 0) >= SCHEMA_VERSION;
  const safe = async <T,>(key: string, fn: () => Promise<T>) => { try { out[key] = await fn(); } catch (e) { (out.errors as Record<string, string>)[key] = (e as Error).message; } };
  out.errors = {};
  if ((out.db as { schema_version: number | null }).schema_version) {
    await safe("import", async () => ({ counts: await importCounts(), cursor: await getState("import_cursor") }));
    await safe("account_check", () => getState("stripe_account_check"));
    await safe("prepare", () => getPrep());
    await safe("bound_invoice", () => getObject("invoice:INV-NQ-11"));
    await safe("webhooks", () => q("SELECT event_id, type, received_at, outcome FROM webhook_events ORDER BY received_at DESC LIMIT 10"));
    if (current) await safe("cases", () => listCases());
  }
  return out;
});
