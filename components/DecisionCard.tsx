import type { ReactNode } from "react";
import Action from "./Action";
import Icon from "./Icon";
import { Disclosure, Pill } from "./ui";
import type { CaseResult } from "@/lib/engine/types";
import { usd, when } from "@/lib/view";

type Approval = { revision: number; status: string; amount_minor: string; credit_note_id: string | null; approved_by: string; approved_at: string; detail: Record<string, unknown> | null };
type Payment = { status: string; amount_minor: string | null; payment_ref: string | null; verified: boolean; via: string; created_at: string };

/** "The UK agreement covers quay-live. The Irish workspace has its own contract. Only UK tickets were counted." — derived from the records. */
export function customerLine(r: CaseResult) {
  const id = r.identity;
  if (id.status !== "verified" || !id.scope || !id.agreement) return null;
  const noun = r.invoice.meter_name === "ticket_outcome" ? "tickets" : "deliveries";
  const others = id.candidates.filter((c) => c.verdict === "excluded").map((c) => {
    const doc = c.reasons.join(" ").match(/cited by ([A-Z][A-Z0-9-]+)/)?.[1];
    return `${c.label} has its own contract${doc ? ` (${doc})` : ""}.`;
  });
  return `The ${r.invoice.customer_label} agreement (${id.agreement.document_id}) covers ${id.scope.label}. ${others.join(" ")} Only ${id.scope.label} ${noun} were counted.`.replace(/\s+/g, " ");
}

const PLAIN: [RegExp, string][] = [
  [/^Outbox emissions/, "Billed events"], [/^Extra emissions/, "Extra events for tickets already counted (§2)"], [/^Distinct tickets/, "Distinct tickets"],
  [/employee/, "Closed by the customer's employees (§3)"], [/^Eligible autonomous/, "Resolved by the agent · billable"],
  [/^Billing scans/, "Billing scans"], [/^Rescans/, "Rescans of the same delivery"], [/^Empty-cart/, "Empty-cart pickups (no charge)"], [/^Signed distinct/, "Signed clean-cart deliveries · billable"],
];
const plain = (l: string) => PLAIN.find(([re]) => re.test(l))?.[1] ?? l;

/** Basis rows: billed → removals with their dollar value → billable. */
export function basisRows(r: CaseResult) {
  const price = r.invoice.unit_amount_minor;
  return (r.usage?.funnel ?? []).map((f, i, all) => ({
    label: plain(f.label), raw: f.label, value: f.value,
    amount: f.value < 0 ? usd(Math.abs(f.value) * price) : i === 0 || i === all.length - 1 ? usd(f.value * price) : null,
    kind: f.value < 0 ? "minus" : i === all.length - 1 ? "final" : i === 0 ? "first" : "mid",
  }));
}

export default function DecisionCard({ caseId, r, revision, approvals, payments, live, kind, memorySaved, drawers, compact }: {
  caseId: string; r: CaseResult; revision: number; approvals: Approval[]; payments: Payment[]; live: boolean; kind: "thread" | "whatif";
  memorySaved: boolean; drawers: ReactNode; compact?: boolean;
}) {
  const d = r.decision;
  const applied = approvals.filter((a) => a.status === "applied" || a.status === "simulated_applied");
  const credit = applied.reduce((a, x) => a + Number(x.amount_minor), 0);
  const isProposal = d.outcome === "propose_credit_note" || d.outcome === "propose_draft_reduction";
  const amount = Math.abs(d.adjustment_minor ?? 0);
  const noun = d.outcome === "propose_draft_reduction" ? "reduction" : "credit";
  const sandboxReady = r.invoice.origin === "stripe_live" && r.invoice.status === "open";
  const canApprove = isProposal && !applied.length && (live ? sandboxReady : true);
  const paid = payments.find((p) => p.status === "succeeded" && p.verified);
  const failed = payments.filter((p) => p.status === "failed");
  const hold = r.identity.status !== "verified";
  const lastDetail = applied.at(-1)?.detail as { amount_remaining?: number; credit_note_number?: string } | null | undefined;

  // A Stripe rejection leaves the approval "failed": say so plainly, with the open balance, and allow a retry.
  const lastFailed = !applied.length ? approvals.filter((a) => a.status === "failed").at(-1) : undefined;
  const failError = String((lastFailed?.detail as { error?: string } | null)?.error ?? "");
  const head = hold ? { t: "On hold · customer match not confirmed", tone: "bad" }
    : lastFailed && isProposal ? { t: `Credit failed · ${usd(r.invoice.amount_remaining_minor)} still open`, tone: "bad" }
    : applied.length ? { t: `${noun === "credit" ? "Credit posted" : "Draft corrected"} · ${usd(credit)}`, tone: "ok" }
      : isProposal ? { t: compact ? (noun === "credit" ? `Approve a ${usd(amount)} credit?` : `Approve a ${usd(amount)} reduction to the draft?`) : `Needs your approval · ${usd(amount)} ${noun}`, tone: "info" }
        : d.outcome === "evidence_hold" ? { t: "On hold · evidence needed", tone: "bad" }
          : { t: "No action needed", tone: "neutral" };

  const line = customerLine(r);
  return (
    <section className={`card decision d-${head.tone}`}>
      <div className="card-b">
        <div className="dc-kicker">Decision {d.simulated && <Pill tone="sim">simulated</Pill>}{kind === "whatif" && <Pill tone="sim">what-if</Pill>}</div>
        <h2 className="dc-head">{head.t}</h2>

        {hold ? (
          <>
            <p className="small">{r.identity.hold_reason}</p>
            <p className="small"><b>Next:</b> {r.identity.required_action}. Usage was not read and no credit can be approved.</p>
          </>
        ) : compact && isProposal && r.usage ? (
          <>
            <div className="dc-sum">
              <div><span className="tiny muted">{noun === "credit" ? "Original invoice" : "Draft shows"}</span><b>{usd(d.original_minor)}</b></div>
              <div><span className="tiny muted">{noun === "credit" ? (applied.length ? "After the credit" : "After posting") : (applied.length ? "Corrected draft" : "After correction")}</span><b>{usd(d.corrected_minor ?? d.original_minor - amount)}</b></div>
            </div>
            <ul className="dc-reasons">
              {basisRows(r).filter((b) => b.kind === "minus").map((b) => <li key={b.label}>{Math.abs(b.value).toLocaleString()} {b.label.charAt(0).toLowerCase() + b.label.slice(1)}{b.amount ? <> · <b>{b.amount}</b></> : null}</li>)}
            </ul>
            <Disclosure summary="Full basis" hint={`${basisRows(r).length} rows`}>
              <div className="basis">{basisRows(r).map((b) => (
                <div key={b.label} className={`b-row ${b.kind}`}><span>{b.label}</span><span className="b-num">{b.value < 0 ? "−" : ""}{Math.abs(b.value).toLocaleString()}</span><span className="b-amt">{b.amount ?? ""}</span></div>))}
              </div>
              {line && <p className="small dc-line"><Icon name="shield" size={13} /> {line}</p>}
            </Disclosure>
          </>
        ) : (
          <>
            {r.usage && <div className="basis">
              {basisRows(r).map((b) => (
                <div key={b.label} className={`b-row ${b.kind}`}>
                  <span>{b.label}</span>
                  <span className="b-num">{b.value < 0 ? "−" : ""}{Math.abs(b.value).toLocaleString()}</span>
                  <span className="b-amt">{b.amount ?? ""}</span>
                </div>
              ))}
            </div>}
            {line && <p className="small dc-line"><Icon name="shield" size={13} /> {line}</p>}
          </>
        )}
        {r.memory && r.memory.outcome !== "none" && <p className={`small dc-mem ${r.memory.outcome}`}><Icon name="clock" size={13} /> {r.memory.message}</p>}

        {lastFailed && isProposal && <div className="callout warn small"><span className="ci">!</span><div><b>Stripe did not accept the {usd(amount)} credit.</b> Nothing was posted; the buyer still sees {usd(r.invoice.amount_remaining_minor)} open.<div className="tiny muted">{failError.slice(0, 240)}</div></div></div>}
        {canApprove && (
          <div className="dc-approve">
            <Action url={`/api/cases/${caseId}/approve`} body={{ revision }} block size="lg" label={lastFailed ? `Retry ${usd(amount)} ${noun}` : `Approve ${usd(amount)} ${noun}`}
              confirm={`${d.simulated ? "Simulated: " : "This writes one credit note to the Stripe sandbox invoice: "}approve ${usd(amount)} for revision ${revision}?`} />
            <div className="tiny muted">{d.simulated ? "Simulated. Nothing is sent to Stripe." : "One credit note on the metered line. Approving twice never creates a second credit."}</div>
          </div>
        )}
        {isProposal && !applied.length && live && !sandboxReady && <div className="status-line"><Pill tone="warn" dot>Not available</Pill> {compact ? "Your private Stripe test invoice is not attached yet (see the status above)." : <>The Stripe sandbox invoice for this thread is not open{r.invoice.origin !== "stripe_live" ? " or not prepared yet" : ""}. Prepare it in presenter tools.</>}</div>}

        {(applied.length > 0 || payments.length > 0) && <ul className="dc-events">
          {applied.map((a) => <li key={a.revision} className="ok"><b>{a.status === "simulated_applied" ? `${noun === "credit" ? "Credit" : "Reduction"} recorded (simulated)` : "Credit note posted"}</b> · {usd(Number(a.amount_minor))}{a.credit_note_id && <> · <span className="mono">{lastDetail?.credit_note_number ?? a.credit_note_id}</span></>}<div className="tiny muted">approved by {a.approved_by} · {when(a.approved_at)}</div></li>)}
          {applied.length > 0 && (noun === "reduction"
            ? <li><b>Upcoming bill</b> · {usd(d.corrected_minor ?? r.invoice.total_minor - credit)} when issued (simulated)</li>
            : <li><b>Balance</b> · {usd(paid ? 0 : lastDetail?.amount_remaining ?? r.invoice.amount_remaining_minor - (d.simulated ? credit : 0))} due</li>)}
          {failed.map((p, i) => <li key={`f${i}`} className="bad"><b>Payment failed</b> · amount still open<div className="tiny muted">{when(p.created_at)} · via {p.via === "webhook" ? "signed webhook" : "re-check"}</div></li>)}
          {paid && <li className="ok"><b>Payment confirmed</b> · {usd(Number(paid.amount_minor ?? 0))}<div className="tiny muted">verified with Stripe · {when(paid.created_at)}{paid.payment_ref ? <> · <span className="mono">{paid.payment_ref}</span></> : null}</div></li>}
        </ul>}

        {!hold && kind === "thread" && !memorySaved && r.identity.scope && (
          <div className="dc-save"><Action url={`/api/cases/${caseId}/save-match`} variant="ghost" label="Save this customer match for future cases" /></div>
        )}
        <div className="dc-drawers">{drawers}</div>
      </div>
    </section>
  );
}
