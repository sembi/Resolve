import { caseRoute } from "@/lib/http";
import { latestResult, recompute } from "@/lib/cases";
import { continueSimulated } from "@/lib/stripe/pool";
export const maxDuration = 60;
export const POST = caseRoute(async (_req, a) => {
  await continueSimulated(a.id, a.actor);
  if (await latestResult(a.id)) await recompute(a.id, a.actor);
  return { ok: true };
});
