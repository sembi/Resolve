import type { CaseResult } from "./engine/types";
import { usd } from "./view";

export type TraceStep = { label: string; state: "done" | "current" | "blocked" };
type Approval = { status: string; amount_minor: string | number };
type Payment = { status: string; verified: boolean };

/**
 * One plain-language line of what Resolve did on a case, in order:
 * "Buyer disputed charge → matched UK workspace → checked contract and closing events → proposed $2,400 credit →
 * waiting for AR". Derived only from the stored revision, approvals and payments.
 */
export function decisionTrace(r: CaseResult | undefined, approvals: Approval[], payments: Payment[] = []): TraceStep[] {
  if (!r) return [{ label: "No buyer question yet", state: "current" }];
  const out: TraceStep[] = [{ label: r.question ? "Buyer disputed the charge" : "Bill reviewed", state: "done" }];
  const id = r.identity;
  if (id.status !== "verified" || !id.scope) {
    out.push({ label: "Customer match not confirmed: no usage read", state: "blocked" });
    return out;
  }
  const excluded = id.candidates.filter((c) => c.verdict === "excluded").map((c) => c.label);
  out.push({ label: `Matched ${id.scope.label}${excluded.length ? ` (excluded ${excluded.join(", ")})` : ""}`, state: "done" });
  if (!r.usage) {
    out.push({ label: "Evidence needed before any amount", state: "blocked" });
    return out;
  }
  out.push({ label: `Checked ${id.agreement?.document_id ?? "the agreement"} and ${r.invoice.meter_name === "ticket_outcome" ? "closing events" : "signed deliveries"}`, state: "done" });
  const d = r.decision;
  const amount = Math.abs(d.adjustment_minor ?? 0);
  if (d.outcome !== "propose_credit_note" && d.outcome !== "propose_draft_reduction") {
    out.push({ label: "Charge supported: no change", state: "done" });
    return out;
  }
  const noun = d.outcome === "propose_draft_reduction" ? "draft reduction" : "credit";
  out.push({ label: `Proposed ${usd(amount)} ${noun}`, state: "done" });
  const applied = approvals.some((a) => a.status === "applied" || a.status === "simulated_applied");
  const failed = !applied && approvals.some((a) => a.status === "failed");
  if (failed) out.push({ label: `Credit failed in Stripe: ${usd(r.invoice.amount_remaining_minor)} still open`, state: "blocked" });
  else if (!applied) out.push({ label: "Waiting for AR approval", state: "current" });
  else {
    out.push({ label: noun === "credit" ? "AR approved · credit posted" : "AR approved · draft corrected", state: "done" });
    if (noun === "credit") out.push(payments.some((p) => p.status === "succeeded" && p.verified) ? { label: "Paid (verified)", state: "done" } : { label: "Waiting for payment", state: "current" });
  }
  return out;
}
