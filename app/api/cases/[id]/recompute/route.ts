import { caseRoute } from "@/lib/http";
import { recompute } from "@/lib/cases";
export const maxDuration = 60;
export const POST = caseRoute(async (_req, a) => {
  const r = await recompute(a.id, a.actor);
  return { revision: r.revision, outcome: r.result.decision.outcome };
});
