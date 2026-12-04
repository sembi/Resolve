import { operator } from "@/lib/http";
import { LIVE_CASE, refreshPayment } from "@/lib/cases";
export const POST = operator(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (id !== LIVE_CASE) throw new Error("Only the live sandbox case has a payable invoice");
  return refreshPayment("refetch", null);
});
