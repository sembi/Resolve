import { reportUsage } from "@/lib/collections/meter";
import { timingSafeEqual } from "node:crypto";
import { q } from "@/lib/db/pool";
import { refreshBoundLedger } from "@/lib/collections/stripe-sources";
import { json } from "@/lib/http";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The scheduled demo checks the least recently observed bound conversations.
// Workspaces without a sandbox continue to use their private sample clock.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    return json({ error: "Scheduled checks are not configured." }, 503);
  const token = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + secret);
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return json({ error: "Unauthorized" }, 401);
  const due = await q<{
    invoice: string;
  }>(`SELECT c.stripe_binding->>'invoice_id' invoice FROM cases c
    JOIN workspaces w ON w.id=c.workspace_id LEFT JOIN collection_ledgers l ON l.case_id=c.id
    WHERE c.mode='live' AND c.kind='thread' AND c.closed_at IS NULL AND c.archived_at IS NULL
    AND c.stripe_binding IS NOT NULL AND w.connections ? 'stripe'
    ORDER BY l.snapshot->>'asOf' NULLS FIRST, c.created_at LIMIT 5`);
  const results = await Promise.allSettled(
    due.map((r) => refreshBoundLedger(r.invoice)),
  );
  const pending = await q<{workspace_id:string}>("SELECT DISTINCT workspace_id FROM investigation_usage WHERE kind='metered' AND reported_at IS NULL AND (attempted_at IS NULL OR attempted_at>now()-interval '23 hours') LIMIT 5");
  const metering = await Promise.allSettled(pending.map(p=>reportUsage(p.workspace_id)));
  const failed = metering.filter(r=>r.status==="rejected").length + results.filter((r) => r.status === "rejected").length;
  return json({ checked: results.filter(r=>r.status==="fulfilled").length, meteringWorkspaces: pending.length, failed }, failed ? 503 : 200);
}
