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
    if (meta.length) {
      out.import = { counts: await importCounts(), cursor: await getState("import_cursor") };
      out.account_check = await getState("stripe_account_check");
      out.prepare = await getPrep();
      out.bound_invoice = await getObject("invoice:INV-NQ-11");
      out.cases = await listCases();
      out.webhooks = await q("SELECT event_id, type, received_at, outcome FROM webhook_events ORDER BY received_at DESC LIMIT 10");
    }
  } catch (e) {
    out.db = { connected: false, error: (e as Error).message };
  }
  return out;
});
