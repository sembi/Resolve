import { operator } from "@/lib/http";
import { recompute } from "@/lib/cases";
export const maxDuration = 60;
export const POST = operator(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const r = await recompute(id, "operator");
  return { revision: r.revision, outcome: r.result.decision.outcome };
});
