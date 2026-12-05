/**
 * Stripe activity for one dispute: the real test-mode objects behind the Relaydesk demo, in order.
 * Meter usage → finalized metered invoice → credit note on the metered line → hosted-invoice payment → signed
 * webhook. Read only from what Resolve has stored (prep state, approvals, payments, webhook log); it never calls
 * Stripe on page render. Simulated cases return the same steps marked simulated, with no Stripe IDs.
 */
import { q } from "../db/pool";
import { usd } from "../view";
import { sandboxAvailable } from "./pool";

export type ActivityState = "done" | "current" | "pending" | "failed";
export type StripeRef = { label: string; id: string; href?: string };
export type ActivityStep = { key: string; title: string; detail: string; state: ActivityState; at?: string; refs: StripeRef[]; note?: string };
export type Activity = {
  live: boolean;
  /** A live case whose private Stripe test invoice is still being prepared (not sample mode). */
  preparing?: boolean;
  steps: ActivityStep[];
  balance: { total: number; credited: number; paid: number; remaining: number } | null;
  hosted_url?: string;
  checks: string[];
};

export const dashboardUrl = (id?: string | null) => {
  if (!id) return undefined;
  const kind = id.startsWith("cn_") ? "credit_notes" : id.startsWith("in_") ? "invoices" : id.startsWith("pi_") ? "payments" : id.startsWith("sub_") ? "subscriptions" : id.startsWith("cus_") ? "customers" : id.startsWith("evt_") ? "events" : id.startsWith("mtr_") ? "billing/meters" : null;
  return kind ? `https://dashboard.stripe.com/test/${kind}/${id}` : undefined;
};
const ref = (label: string, id?: string | null): StripeRef[] => (id ? [{ label, id, href: dashboardUrl(id) }] : []);

export type ActivityInput = {
  live: boolean;
  invoice: { id?: string; number?: string | null; total: number; quantity?: number | null; unit_amount?: number | null; status?: string; livemode?: boolean; hosted_url?: string | null; line_item_id?: string; customer_id?: string; subscription_id?: string } | null;
  prep?: { meter_id?: string; expected_units?: number; aggregated_units?: number; batches?: number; clock_id?: string; finalized_at?: string; strategy?: string } | null;
  approvals: { status: string; amount_minor: number; credit_note_id: string | null; approved_at: string; detail: Record<string, unknown> | null }[];
  replays: number;
  payments: { status: string; amount_minor: number | null; payment_ref: string | null; verified: boolean; via: string; event_id: string | null; created_at: string; detail: Record<string, unknown> | null }[];
  webhooks: { event_id: string; type: string; received_at: string; livemode: boolean; outcome: Record<string, unknown> | null }[];
  proposed: number | null;
};

export function buildActivity(i: ActivityInput): Activity {
  const steps: ActivityStep[] = [];
  const inv = i.invoice;
  const live = i.live && !!inv?.id;
  const qty = inv?.quantity ?? null;

  // 1. Usage → meter
  steps.push(live
    ? {
        key: "meter", title: "Usage reported to the Stripe meter",
        detail: i.prep?.aggregated_units != null
          ? `${i.prep.aggregated_units.toLocaleString()} units aggregated by Stripe${i.prep.batches ? ` from ${i.prep.batches} billing-outbox batches` : ""}${i.prep.strategy === "test_clock" ? " · period closed with a test clock" : ""}`
          : `${(qty ?? 0).toLocaleString()} units on the metered line`,
        state: "done", refs: [...ref("Meter", i.prep?.meter_id), ...ref("Subscription", inv?.subscription_id), ...ref("Test clock", i.prep?.clock_id)],
      }
    : { key: "meter", title: "Usage recorded", detail: "6,000 billing-outbox events from the sample product database (simulated, not sent to Stripe)", state: "done", refs: [] });

  // 2. Invoice finalized
  steps.push(live
    ? {
        key: "invoice", title: `Invoice finalized${inv!.number ? ` · ${inv!.number}` : ""}`,
        detail: `${qty != null ? `${qty.toLocaleString()} units × ${usd(inv!.unit_amount ?? 200)} metered line = ` : ""}${usd(inv!.total)} · send_invoice · ${inv!.livemode === false ? "livemode=false" : "livemode unknown"}`,
        state: "done", at: i.prep?.finalized_at, refs: [...ref("Invoice", inv!.id), ...ref("Metered line", inv!.line_item_id)],
      }
    : { key: "invoice", title: "Invoice INV-NQ-11 (sample)", detail: `${usd(inv?.total ?? 1200000)} · fixture copy, no Stripe object`, state: "done", refs: [] });

  // 3. Credit note
  const applied = [...i.approvals].reverse().find((a) => a.status === "applied" || a.status === "simulated_applied");
  const failed = !applied ? [...i.approvals].reverse().find((a) => a.status === "failed") : undefined;
  const pendingA = !applied && !failed ? i.approvals.find((a) => a.status === "pending") : undefined;
  const credited = applied ? Number(applied.amount_minor) : 0;
  if (applied?.status === "applied") {
    const d = applied.detail ?? {};
    steps.push({
      key: "credit", title: `Credit note issued${d.credit_note_number ? ` · ${d.credit_note_number}` : ""}`,
      detail: `${usd(credited)} on the metered line after AR approval${d.livemode === false ? " · livemode=false" : ""}${typeof d.amount_remaining === "number" ? ` · Stripe shows ${usd(d.amount_remaining)} remaining` : ""}`,
      state: "done", at: applied.approved_at, refs: [...ref("Credit note", applied.credit_note_id), ...(typeof d.pdf === "string" ? [{ label: "Download", id: "PDF", href: d.pdf }] : [])],
      note: i.replays ? `Approval replayed ${i.replays}× · same idempotency key, no second credit note` : undefined,
    });
  } else if (applied) {
    steps.push({ key: "credit", title: "Credit recorded (simulated)", detail: `${usd(credited)} · no Stripe write in sample mode`, state: "done", at: applied.approved_at, refs: [],
      note: i.replays ? `Approval replayed ${i.replays}× · no second credit` : undefined });
  } else if (failed) {
    steps.push({ key: "credit", title: "Credit note failed in Stripe", detail: `${String(failed.detail?.error ?? "Stripe rejected the request").slice(0, 220)} · nothing was credited`, state: "failed", at: failed.approved_at, refs: [] });
  } else {
    steps.push({ key: "credit", title: pendingA ? "Credit note being created" : "Credit note waiting for AR approval", detail: i.proposed ? `${usd(i.proposed)} proposed against the metered line. Stripe is written only after approval.` : "No credit proposed yet.", state: "current", refs: [] });
  }

  // 4. Payment
  const paid = i.payments.find((p) => p.status === "succeeded" && p.verified);
  const lastFail = [...i.payments].reverse().find((p) => p.status === "failed");
  const total = inv?.total ?? 0;
  const paidAmt = paid ? Number(paid.amount_minor ?? total - credited) : 0;
  const remaining = paid ? Math.max(0, total - credited - paidAmt) : total - credited;
  if (!live) steps.push({ key: "payment", title: "Card payment", detail: "Unavailable in sample mode. A live workspace pays on Stripe's hosted invoice page.", state: "pending", refs: [] });
  else if (paid) steps.push({ key: "payment", title: "Payment succeeded", detail: `${usd(paidAmt)} by test card on the hosted invoice · verified by re-reading the invoice (${paid.via})`, state: "done", at: paid.created_at, refs: ref("Payment", paid.payment_ref) });
  else if (lastFail) steps.push({ key: "payment", title: "Payment failed", detail: `The invoice stays open with ${usd(remaining)} remaining. The buyer can retry.`, state: "failed", at: lastFail.created_at, refs: [] });
  else steps.push({ key: "payment", title: "Waiting for the buyer's payment", detail: `${usd(remaining)} due on the Stripe-hosted invoice${credited ? " after the credit" : ""}`, state: applied ? "current" : "pending", refs: [] });

  // 5. Webhooks
  if (live) {
    const dup = i.webhooks.reduce((t, w) => t + Number(w.outcome?.duplicates ?? 0), 0);
    steps.push(i.webhooks.length
      ? { key: "webhook", title: `Webhook received · ${i.webhooks.map((w) => w.type).filter((v, k, a) => a.indexOf(v) === k).join(", ")}`,
          detail: `Signature verified, stored once per event ID${dup ? ` · ${dup} redelivery${dup === 1 ? "" : "ies"} ignored` : ""}`,
          state: i.webhooks.some((w) => w.type === "invoice.payment_failed") && !paid ? "failed" : "done", at: i.webhooks.at(-1)!.received_at, refs: i.webhooks.slice(-3).flatMap((w) => ref(w.type, w.event_id)) }
      : { key: "webhook", title: "Webhook", detail: "Stripe notifies /api/stripe/webhook when the invoice is paid or a payment fails.", state: "pending", refs: [] });
  }

  const checks = live ? [
    `Test-mode objects only${inv?.livemode === false ? " (invoice livemode=false)" : ""}`,
    "Account ID verified against the expected test account before any write",
    "One idempotency key per approved case revision",
  ] : ["Sample mode: amounts are recorded in Resolve only and marked simulated"];

  return { live, steps, balance: inv ? { total, credited, paid: paidAmt, remaining } : null, hosted_url: live ? inv?.hosted_url ?? undefined : undefined, checks };
}

/** Loads the stored records for a case and builds its activity. */
export async function stripeActivity(caseId: string): Promise<Activity> {
  const c = (await q<{ mode: string; stripe_binding: Record<string, string> | null }>("SELECT mode, stripe_binding FROM cases WHERE id=$1", [caseId]))[0];
  const res = (await q<{ result: { invoice: Record<string, unknown> & { stripe?: Record<string, unknown> }; decision: { adjustment_minor?: number | null; outcome: string } } }>("SELECT result FROM case_results WHERE case_id=$1 ORDER BY revision DESC LIMIT 1", [caseId]))[0]?.result;
  const b = c?.stripe_binding ?? null;
  const st = (res?.invoice.stripe ?? {}) as Record<string, unknown>;
  const invoiceId = (st.invoice_id as string) ?? b?.invoice_id;
  const [approvals, replays, payments, webhooks, prepRow] = await Promise.all([
    q<ActivityInput["approvals"][number]>("SELECT status, amount_minor::int amount_minor, credit_note_id, approved_at, detail FROM approvals WHERE case_id=$1 ORDER BY revision", [caseId]),
    q<{ n: string }>("SELECT count(*) n FROM audit_log WHERE case_id=$1 AND action='approve_replay'", [caseId]),
    invoiceId ? q<ActivityInput["payments"][number]>("SELECT status, amount_minor::int amount_minor, payment_ref, verified, via, event_id, created_at, detail FROM payments WHERE invoice_id=$1 ORDER BY created_at", [invoiceId]) : Promise.resolve([]),
    invoiceId ? q<ActivityInput["webhooks"][number]>("SELECT event_id, type, received_at, livemode, outcome FROM webhook_events WHERE object_id=$1 ORDER BY received_at", [invoiceId]) : Promise.resolve([]),
    b?.run_id ? q<{ value: Record<string, unknown> }>("SELECT value FROM setup_state WHERE key LIKE 'stripe_prepare%' AND value->>'run_id'=$1 LIMIT 1", [b.run_id]) : Promise.resolve([]),
  ]);
  const prep = prepRow[0]?.value;
  const finalized = (prep?.log as { at: string; msg: string }[] | undefined)?.find((l) => /finaliz/i.test(l.msg))?.at;
  const d = res?.decision;
  if (c?.mode === "live" && !invoiceId && (await sandboxAvailable().catch(() => ({ ok: false }))).ok) return { ...buildActivity({ live: false, invoice: null, approvals: [], replays: 0, payments: [], webhooks: [], proposed: null }), preparing: true, checks: [] };
  // Bound before the first question: describe the invoice from the binding and its preparation run.
  const units = (prep?.aggregated_units ?? prep?.preview_units ?? prep?.expected_units) as number | undefined;
  const fromPrep = !res && b && prep ? { id: invoiceId, number: (prep.invoice_number as string) ?? null, total: (units ?? 0) * 200, quantity: units ?? null, unit_amount: 200,
    livemode: false, hosted_url: (prep.hosted_invoice_url as string) ?? null, line_item_id: b.line_item_id, customer_id: b.customer_id, subscription_id: b.subscription_id } : null;
  return buildActivity({
    live: c?.mode === "live" && !!invoiceId,
    invoice: fromPrep ?? (res ? {
      id: invoiceId, number: (st.number as string) ?? (prep?.invoice_number as string) ?? null, total: Number(res.invoice.total_minor ?? 0),
      quantity: (res.invoice.quantity as number) ?? null, unit_amount: (res.invoice.unit_amount_minor as number) ?? null, status: res.invoice.status as string,
      livemode: st.livemode as boolean | undefined, hosted_url: (st.hosted_invoice_url as string) ?? (prep?.hosted_invoice_url as string) ?? null,
      line_item_id: (st.line_item_id as string) ?? b?.line_item_id, customer_id: b?.customer_id, subscription_id: b?.subscription_id,
    } : null),
    prep: prep ? { meter_id: prep.meter_id as string, expected_units: prep.expected_units as number, aggregated_units: prep.aggregated_units as number, batches: (prep.batches as unknown[] | undefined)?.length, clock_id: prep.clock_id as string, finalized_at: finalized, strategy: prep.strategy as string } : null,
    approvals, replays: Number(replays[0]?.n ?? 0), payments, webhooks,
    proposed: d && (d.outcome === "propose_credit_note" || d.outcome === "propose_draft_reduction") ? Math.abs(d.adjustment_minor ?? 0) : null,
  });
}
