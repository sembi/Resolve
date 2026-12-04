import { operator } from "@/lib/http";
import { approve } from "@/lib/cases";
export const maxDuration = 60;
export const POST = operator(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const { revision } = (await req.json()) as { revision: number };
  return approve(id, Number(revision), "AR analyst (operator session)");
});
