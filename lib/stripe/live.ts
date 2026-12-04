import type Stripe from "stripe";
import { q } from "../db/pool";
import type { RawStore } from "../sources/store";
import { fixtureInvoice } from "../engine/run";
import type { InvoiceSnapshot } from "../engine/types";
import { getObject, requireVerifiedAccount, stripe } from "./client";
import { LIVE_INVOICE_REF } from "./prepare";

export interface Binding { invoice_id: string; account_id: string; line_item_id: string; customer_id: string; subscription_id?: string; price_id?: string; run_id?: string; clock_id?: string }

/** The Stripe sandbox invoice bound to one conversation thread (each fresh run binds a new thread). */
export async function boundInvoice(caseId: string): Promise<Binding | undefined> {
  const r = await q<{ stripe_binding: Binding | null }>("SELECT stripe_binding FROM cases WHERE id=$1", [caseId]);
  return r[0]?.stripe_binding ?? undefined;
}
/** Threads (not what-if runs) bound to a Stripe invoice. */
export async function threadsForInvoice(invoiceId: string) {
  return q<{ id: string; status: string; archived_at: string | null; thread_role: string | null }>("SELECT id, status, archived_at, thread_role FROM cases WHERE kind='thread' AND stripe_binding->>'invoice_id'=$1 ORDER BY created_at", [invoiceId]);
}
/** The newest bound invoice from the preparation run (presenter tools). */
export async function latestPreparedInvoice() {
  const o = await getObject(`invoice:${LIVE_INVOICE_REF}`);
  if (!o) return undefined;
  return { invoice_id: o.stripe_id, account_id: o.account_id, ...(o.data as Omit<Binding, "invoice_id" | "account_id">) } as Binding;
}

export async function issuedCreditNotes(invoiceId: string) {
  const out: Stripe.CreditNote[] = [];
  for await (const cn of stripe().creditNotes.list({ invoice: invoiceId, limit: 100 })) out.push(cn);
  return out;
}

/** Re-fetch the real sandbox invoice and bind it to the logical INV-NQ-11 record. */
export async function liveInvoiceSnapshot(raw: RawStore, caseId: string): Promise<InvoiceSnapshot> {
  const b = await boundInvoice(caseId);
  if (!b) throw new Error("No sandbox invoice is bound yet. Prepare it on /setup.");
  const account = await requireVerifiedAccount();
  if (account !== b.account_id) throw new Error("Bound invoice belongs to a different Stripe account");
  const inv = await stripe().invoices.retrieve(b.invoice_id);
  if (inv.livemode) throw new Error("Invoice is livemode — refusing");
  const line = inv.lines.data.find((l) => l.id === b.line_item_id);
  if (!line) throw new Error("Bound metered line not found on invoice");
  const credits = (await issuedCreditNotes(inv.id)).filter((c) => c.status === "issued");
  const prior = credits.reduce((a, c) => a + c.amount, 0);
  const logical = await fixtureInvoice(raw, LIVE_INVOICE_REF);
  const md = inv.metadata ?? {};
  return {
    ...logical,
    origin: "stripe_live",
    seller: md.seller ?? logical.seller,
    erp_debtor_id: md.erp_debtor_id ?? logical.erp_debtor_id,
    period_start: md.logical_period_start ?? logical.period_start,
    period_end_exclusive: md.logical_period_end_exclusive ?? logical.period_end_exclusive,
    status: inv.status ?? "unknown",
    quantity: line.quantity ?? 0,
    unit_amount_minor: line.quantity ? Math.round(line.amount / line.quantity) : logical.unit_amount_minor,
    line_amount_minor: line.amount,
    total_minor: inv.total,
    amount_remaining_minor: inv.amount_remaining,
    prior_credit_minor: prior,
    customer_label: inv.customer_name ?? logical.customer_label,
    stripe: {
      invoice_id: inv.id, line_item_id: line.id, customer_id: typeof inv.customer === "string" ? inv.customer : inv.customer?.id ?? "",
      number: inv.number, hosted_invoice_url: inv.hosted_invoice_url, livemode: inv.livemode,
      sandbox_period_start: new Date(line.period.start * 1000).toISOString(), sandbox_period_end: new Date(line.period.end * 1000).toISOString(),
    },
  };
}

export interface PaymentCheck { invoice_id: string; status: string | null; amount_paid: number; amount_remaining: number; total: number; payment_verified: boolean; payment_ref?: string; detail: string }

/** Verify a successful payment from Stripe's own state (never from the webhook body alone). */
export async function verifyInvoicePayment(invoiceId: string): Promise<PaymentCheck> {
  const st = stripe();
  const inv = await st.invoices.retrieve(invoiceId);
  if (inv.livemode) throw new Error("livemode invoice");
  const base = { invoice_id: inv.id, status: inv.status, amount_paid: inv.amount_paid, amount_remaining: inv.amount_remaining, total: inv.total };
  if (inv.status !== "paid") return { ...base, payment_verified: false, detail: `Invoice is ${inv.status}; ${inv.amount_remaining} remaining` };
  const payments = await st.invoicePayments.list({ invoice: inv.id, limit: 10 });
  for (const p of payments.data) {
    if (p.status !== "paid") continue;
    const piRef = p.payment.payment_intent;
    const piId = typeof piRef === "string" ? piRef : piRef?.id;
    if (piId) {
      const pi = await st.paymentIntents.retrieve(piId);
      if (pi.status === "succeeded" && !pi.livemode && pi.amount_received === inv.amount_paid)
        return { ...base, payment_verified: true, payment_ref: pi.id, detail: `PaymentIntent ${pi.id} succeeded for ${pi.amount_received}` };
    }
    const chRef = p.payment.charge;
    const chId = typeof chRef === "string" ? chRef : chRef?.id;
    if (chId) {
      const ch = await st.charges.retrieve(chId);
      if (ch.status === "succeeded" && ch.paid && !ch.livemode) return { ...base, payment_verified: true, payment_ref: ch.id, detail: `Charge ${ch.id} succeeded` };
    }
  }
  return { ...base, payment_verified: false, detail: "Invoice marked paid but no succeeded card payment was found (e.g. paid out of band)" };
}

export async function recordPayment(caseId: string | null, invoiceId: string, status: "succeeded" | "failed", via: "webhook" | "refetch", verified: boolean, amount: number | null, ref: string | null, eventId: string | null, detail: unknown) {
  await q(`INSERT INTO payments(invoice_id,case_id,status,amount_minor,payment_ref,verified,via,event_id,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
    [invoiceId, caseId, status, amount, ref, verified, via, eventId, JSON.stringify(detail)]);
}
