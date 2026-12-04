import { operator } from "@/lib/http";
import { createSimulationRun } from "@/lib/cases";
export const maxDuration = 60;
export const POST = operator(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  return { id: await createSimulationRun(id, "operator") };
});
