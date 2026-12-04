import { operator } from "@/lib/http";
import { refreshPayment } from "@/lib/cases";
import { boundInvoice } from "@/lib/stripe/live";
export const POST = operator(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const b = await boundInvoice(id);
  if (!b) throw new Error("This thread has no payable sandbox invoice");
  return refreshPayment(b.invoice_id, "refetch", null);
});
