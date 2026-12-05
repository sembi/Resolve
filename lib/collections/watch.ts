// A watch follows one receivable until a ledger entry settles it. The demo clock
// only advances when the judge delivers a signal. No real email is sent.
export type Facts = {
  invoice: string;
  customer: string;
  balance: number;
  state: "draft" | "open" | "paid" | "void";
  due?: string;
  retry?: string;
  promised?: string;
  disputed?: boolean;
  portalStatus?:
    "rejected" | "received" | "approved" | "payment_initiated" | "paid";
  paymentReported?: boolean;
  unapplied?: number;
  paidFromStripe?: boolean;
  reviewedAt?: string;
};
export type WatchAction = "closed" | "wait" | "review" | "reconcile" | "remind";
export type Decision = {
  action: WatchAction;
  title: string;
  why: string;
  next?: string;
};
export function decide(f: Facts, today: string): Decision {
  if (f.state === "void")
    return {
      action: "closed",
      title: "Stop collection",
      why: "The invoice was voided.",
    };
  if (f.state === "draft")
    return {
      action: "wait",
      title: "Wait for issuance",
      why: "The vendor has not issued this bill.",
    };
  if (f.state === "paid" || f.balance === 0)
    return {
      action: "closed",
      title: "Stop reminders",
      why: f.paidFromStripe
        ? "Payment was applied to this invoice."
        : "The invoice has no collectible balance.",
    };
  if (f.disputed)
    return {
      action: "review",
      title: "Investigate the charge",
      why: "A buyer question is open. Pause reminders until the charge is checked.",
    };
  if ((f.unapplied ?? 0) > 0)
    return {
      action: "reconcile",
      title: "Match the transfer",
      why: "Money arrived. The invoice still has an open balance.",
    };
  if (f.portalStatus) {
    const titles = {
      rejected: "Resolve the portal rejection",
      received: "Watch for AP approval",
      approved: "Check the payment schedule",
      payment_initiated: "Watch for settlement",
      paid: "Trace the portal payment",
    } as const;
    return {
      action: f.portalStatus === "rejected" ? "review" : "wait",
      title: titles[f.portalStatus],
      why:
        f.portalStatus === "rejected"
          ? "AP rejected the submission. Inspect its reason before resending."
          : "AP reports " +
            f.portalStatus.replace("_", " ") +
            ". Check the payment ledger before closing or contacting the buyer.",
    };
  }
  if (f.paymentReported)
    return {
      action: "wait",
      title: "Trace reported payment",
      why: "The buyer supplied remittance advice. Await confirmation that funds arrived.",
    };
  if (f.promised && f.promised >= today)
    return {
      action: "wait",
      title: "Honor the promise",
      why: "The buyer gave a payment date.",
      next: f.promised,
    };
  if (f.retry && f.retry >= today)
    return {
      action: "wait",
      title: "Let Stripe retry",
      why: "Stripe has already scheduled another payment attempt.",
      next: f.retry,
    };
  if (f.reviewedAt && f.reviewedAt >= today)
    return {
      action: "wait",
      title: "Await buyer reply",
      why: "A reminder has already been prepared for this follow-up window.",
      next: f.reviewedAt,
    };
  if (f.due && today >= f.due)
    return {
      action: "remind",
      title: "Prepare a reminder",
      why: "The invoice is due, with an open balance and no active hold.",
    };
  return {
    action: "wait",
    title: "Watch the invoice",
    why: f.due
      ? "The payment deadline is still ahead."
      : "Check payment terms before scheduling outreach.",
    next: f.due,
  };
}
export interface Allocation {
  invoice_ref: string;
  amount_minor: number;
}
export function validateAllocation(
  advice: {
    transfer_reference: string;
    currency: string;
    allocations: Allocation[];
  },
  bank: {
    transfer_reference: string;
    currency: string;
    settled_minor: number;
    status: string;
  },
  open: Record<string, number>,
) {
  return (
    bank.status === "settled" &&
    bank.currency === advice.currency &&
    bank.transfer_reference === advice.transfer_reference &&
    advice.allocations.length > 0 &&
    new Set(advice.allocations.map((a) => a.invoice_ref)).size ===
      advice.allocations.length &&
    advice.allocations.every(
      (a) =>
        Number.isSafeInteger(a.amount_minor) &&
        a.amount_minor > 0 &&
        a.amount_minor <= (open[a.invoice_ref] ?? 0),
    ) &&
    advice.allocations.reduce((sum, a) => sum + a.amount_minor, 0) ===
      bank.settled_minor
  );
}
