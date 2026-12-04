import { operator } from "@/lib/http";
import { createSimulationRun } from "@/lib/cases";
export const maxDuration = 60;
export const POST = operator(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { memory_mode?: string };
  const mode = b.memory_mode === "ignore" || b.memory_mode === "revoked" ? b.memory_mode : "use";
  return { id: await createSimulationRun(id, "operator", mode) };
});
