import { operator } from "@/lib/http";
import { saveMatch } from "@/lib/memory";
export const POST = operator(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  return { fact: await saveMatch(id, "operator") };
});
