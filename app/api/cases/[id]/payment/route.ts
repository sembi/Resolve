import { caseRoute } from "@/lib/http";
import { refreshPayment } from "@/lib/cases";
import { boundInvoice } from "@/lib/stripe/live";
export const POST = caseRoute(async (_req, a) => {
  const b = await boundInvoice(a.id);
  if (!b) throw new Error("This thread has no payable sandbox invoice");
  return refreshPayment(b.invoice_id, "refetch", null);
});
