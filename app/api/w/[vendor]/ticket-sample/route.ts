import { judgeRoute } from "@/lib/http";
import { ensureWorkspace } from "@/lib/workspaces";
import { caseEvents } from "@/lib/cases";
import { PgStore } from "@/lib/db/pgStore";
import { ScopedStore } from "@/lib/sources/store";
import { resolveCommercialChain, resolveTenant } from "@/lib/engine/identity";
import { deterministicExtract } from "@/lib/engine/extract";
import { fixtureInvoice } from "@/lib/engine/run";
import { q } from "@/lib/db/pool";
import { missingEvidence } from "@/lib/collections/connections";

export const GET = judgeRoute(
  async (_req, judge, ctx: { params: Promise<{ vendor: string }> }) => {
    const { vendor } = await ctx.params;
    if (vendor !== "relaydesk")
      throw Error("This invoice uses delivery receipts.");
    const { ws, caseId } = await ensureWorkspace(judge, vendor);
    if (missingEvidence(vendor, ws.connections).length)
      throw Error("Connect the invoice and supporting records first.");
    const raw = await PgStore.forWorkspace(ws.id);
    const inv = await fixtureInvoice(raw, "INV-NQ-11");
    const store = new ScopedStore(raw, inv.seller);
    const at = new Date().toISOString();
    const chain = await resolveCommercialChain(store, inv, at);
    if (!chain.agreement) throw Error("Could not verify this agreement.");
    const terms = await deterministicExtract({
      invoice: inv,
      agreement: chain.agreement,
      question: "",
    });
    const match = await resolveTenant(
      store,
      inv,
      chain,
      terms,
      await caseEvents(caseId),
      at,
    );
    if (match.status !== "verified" || !match.scope)
      throw Error("Confirm the customer match before reading usage.");
    const rows = await q<{ ticket: string }>(
      `SELECT ticket FROM (SELECT DISTINCT data->>'ticket_id' AS ticket FROM src_rows WHERE source='product.billing_outbox'
 AND scope_key=$1 AND data->>'meter_name'=$2 AND (data->>'occurred_at')::timestamptz >= $3::timestamptz AND (data->>'occurred_at')::timestamptz < $4::timestamptz) items ORDER BY random() LIMIT 5`,
      [
        match.scope.value,
        inv.meter_name,
        inv.period_start,
        inv.period_end_exclusive,
      ],
    );
    return { tickets: rows.map((r) => r.ticket) };
  },
);
