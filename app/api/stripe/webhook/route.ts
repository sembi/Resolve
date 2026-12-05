import { refreshCashEvent } from "@/lib/collections/cash";
import { refreshBoundLedger } from "@/lib/collections/stripe-sources";
import { fulfillPack } from "@/lib/collections/billing";
import { verifyEnrollment } from "@/lib/collections/enrollment";
import Stripe from "stripe";
import { env } from "@/lib/env";
import { json } from "@/lib/http";
import { q } from "@/lib/db/pool";
import { threadsForInvoice } from "@/lib/stripe/live";
import { refreshPayment } from "@/lib/cases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const COLLECTION_EVENTS = new Set(["invoice.sent","invoice.finalized","invoice.updated","invoice.paid","invoice.payment_succeeded","invoice.payment_failed","invoice.voided","invoice_payment.paid","credit_note.created","credit_note.updated","credit_note.voided"]);
const HANDLED = new Set(["invoice.payment_succeeded", "invoice.paid", "invoice.payment_failed"]);

/** Public, signature-validated. Raw bytes are verified before anything is parsed or stored. */
export async function POST(req: Request) {
  const secret = env.webhookSecret();
  if (!secret) return json({ error: "Webhook secret not configured" }, 503);
  const sig = req.headers.get("stripe-signature");
  if (!sig) return json({ error: "Missing Stripe-Signature" }, 400);
  const raw = Buffer.from(await req.arrayBuffer());
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(raw, sig, secret);
  } catch {
    return json({ error: "Invalid signature" }, 400);
  }
  if (event.livemode) return json({ error: "Live events rejected" }, 400);
  const obj = event.data.object as { id?: string; object?: string; invoice?: string; customer?: string };
  const inserted = await q("INSERT INTO webhook_events(event_id,type,livemode,object_id) VALUES($1,$2,$3,$4) ON CONFLICT (event_id) DO NOTHING RETURNING event_id", [event.id, event.type, event.livemode, obj.id ?? null]);
  if (!inserted.length) {
    // Count redeliveries so the Stripe activity view can show that a replay changed nothing.
    await q("UPDATE webhook_events SET outcome = COALESCE(outcome,'{}'::jsonb) || jsonb_build_object('duplicates', COALESCE((outcome->>'duplicates')::int,0)+1) WHERE event_id=$1", [event.id]);
    return json({ received: true, duplicate: true });
  }
  let outcome: Record<string, unknown> = { handled: false };
  try {
    if (event.type === "checkout.session.completed" && event.data.object.metadata?.resolve_product === "resolve_enrollment_v1") {
      await verifyEnrollment(event.data.object.id);
      outcome = {handled:true, product:"workspace_enrollment"};
    } else if (event.type === "checkout.session.completed" && event.data.object.metadata?.resolve_product === "investigations_v1") {
      await fulfillPack(event.data.object.id);
      outcome = { handled: true, product: "investigation_pack" };
    } else if (HANDLED.has(event.type) && obj.object === "invoice") {
      const threads = obj.id ? await threadsForInvoice(obj.id) : [];
      if (!threads.length) outcome = { handled: false, reason: "Invoice is not bound to any conversation thread" };
      else {
        const pc = await refreshPayment(obj.id!, "webhook", event.id, event.type === "invoice.payment_failed" ? "failed" : "succeeded");
        outcome = { handled: true, invoice: pc.invoice_id, status: pc.status, payment_verified: pc.payment_verified, amount_paid: pc.amount_paid, amount_remaining: pc.amount_remaining };
      }
    }
    if (event.type === "customer_cash_balance_transaction.created" && typeof obj.customer === "string") {
      const bound = await q<{invoice:string}>(`SELECT DISTINCT stripe_binding->>'invoice_id' invoice FROM cases
        WHERE workspace_id IS NOT NULL AND mode='live' AND archived_at IS NULL AND stripe_binding->>'customer_id'=$1`,[obj.customer]);
      await refreshCashEvent(undefined,obj.customer);
      for (const row of bound) await refreshBoundLedger(row.invoice);
      outcome.refreshed_customer_invoices = bound.length;
    }
    if (COLLECTION_EVENTS.has(event.type)) {
      const invoice = obj.object === "invoice" ? obj.id : obj.invoice;
      if (typeof invoice==="string") { outcome.refreshed_watches = await refreshBoundLedger(invoice); await refreshCashEvent(invoice); }
    }
  } catch (e) {
    // Release the dedupe key so Stripe's automatic retry can process this event again.
    await q("DELETE FROM webhook_events WHERE event_id=$1", [event.id]);
    return json({ error: "Processing failed; will retry", detail: (e as Error).message.slice(0, 200) }, 500);
  }
  await q("UPDATE webhook_events SET outcome=$2 WHERE event_id=$1", [event.id, JSON.stringify(outcome)]);
  return json({ received: true });
}
