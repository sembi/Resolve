import { caseRoute } from "@/lib/http";
import { latestResult, recompute } from "@/lib/cases";
import { claimForCase, poolSummary } from "@/lib/stripe/pool";
export const maxDuration = 60;
/** Bind one prepared sandbox invoice to this judge thread (atomic, idempotent), then recompute against Stripe. */
export const POST = caseRoute(async (_req, a) => {
  const r = await claimForCase(a.id, a.actor);
  const latest = await latestResult(a.id);
  // Recompute once the binding exists but the current revision still reflects the fixture bill.
  if (r.binding && latest && latest.result.invoice.origin !== "stripe_live") await recompute(a.id, a.actor);
  return { ...r, pool: await poolSummary() };
});
