import Stripe from "stripe";
import { env } from "@/lib/env";
import { json } from "@/lib/http";
import { q } from "@/lib/db/pool";
import { threadsForInvoice } from "@/lib/stripe/live";
import { refreshPayment } from "@/lib/cases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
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
  const obj = event.data.object as { id?: string; object?: string };
  const inserted = await q("INSERT INTO webhook_events(event_id,type,livemode,object_id) VALUES($1,$2,$3,$4) ON CONFLICT (event_id) DO NOTHING RETURNING event_id", [event.id, event.type, event.livemode, obj.id ?? null]);
  if (!inserted.length) return json({ received: true, duplicate: true });
  let outcome: Record<string, unknown> = { handled: false };
  try {
    if (HANDLED.has(event.type) && obj.object === "invoice") {
      const threads = obj.id ? await threadsForInvoice(obj.id) : [];
      if (!threads.length) outcome = { handled: false, reason: "Invoice is not bound to any conversation thread" };
      else {
        const pc = await refreshPayment(obj.id!, "webhook", event.id, event.type === "invoice.payment_failed" ? "failed" : "succeeded");
        outcome = { handled: true, invoice: pc.invoice_id, status: pc.status, payment_verified: pc.payment_verified, amount_paid: pc.amount_paid, amount_remaining: pc.amount_remaining };
      }
    }
  } catch (e) {
    // Release the dedupe key so Stripe's automatic retry can process this event again.
    await q("DELETE FROM webhook_events WHERE event_id=$1", [event.id]);
    return json({ error: "Processing failed; will retry", detail: (e as Error).message.slice(0, 200) }, 500);
  }
  await q("UPDATE webhook_events SET outcome=$2 WHERE event_id=$1", [event.id, JSON.stringify(outcome)]);
  return json({ received: true });
}
