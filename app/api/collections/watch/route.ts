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
  const failed = results.filter((r) => r.status === "rejected").length;
  return json({ checked: results.length - failed, failed }, failed ? 503 : 200);
}
