import { caseRoute } from "@/lib/http";
import { latestResult, recompute } from "@/lib/cases";
import { reserveForCase } from "@/lib/stripe/pool";
export const maxDuration = 60;
/**
 * Bind this judge thread to its own sandbox invoice (atomic, idempotent). If none is ready, make sure one is being
 * prepared and advance preparation by one bounded step; the AR panel polls this route until it is bound.
 * Returns only judge-safe state: no pool counts.
 */
export const POST = caseRoute(async (_req, a) => {
  const r = await reserveForCase(a.id, a.actor);
  const latest = await latestResult(a.id);
  if (r.binding && latest && latest.result.invoice.origin !== "stripe_live") await recompute(a.id, a.actor);
  return { state: r.state, bound: !!r.binding, progress: r.progress ?? null };
});
