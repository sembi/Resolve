import type { PoolClient } from "pg";
import type Stripe from "stripe";
import { q } from "../db/pool";
import { stripe, requireVerifiedAccount } from "../stripe/client";

const PACK = { amount: 500, units: 5, currency: "usd" } as const;
export async function wallet(ws: string) {
  const [row] = await q<{ packs: number; used: number; demo: number }>(
    `SELECT
    (SELECT count(*)::int FROM resolve_pack_orders WHERE workspace_id=$1 AND fulfilled) packs,
    (SELECT count(*)::int FROM investigation_usage WHERE workspace_id=$1 AND kind='prepaid') used,
    (SELECT count(*)::int FROM investigation_usage WHERE workspace_id=$1 AND kind='demo') demo`,
    [ws],
  );
  return { remaining: row.packs * PACK.units - row.used, ...row };
}

// Called inside the transaction that persists a completed, evidence-backed investigation.
// Free samples are labelled separately and never deducted retrospectively.
export async function recordInvestigation(
  cl: PoolClient,
  ws: string,
  caseId: string,
  revision: number,
) {
  await cl.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [ws]);
  await cl.query(
    `INSERT INTO investigation_usage(case_id,workspace_id,revision,kind)
    SELECT $1,$2,$3,CASE WHEN
    (SELECT count(*) FROM resolve_pack_orders WHERE workspace_id=$2 AND fulfilled)*5 >
    (SELECT count(*) FROM investigation_usage WHERE workspace_id=$2 AND kind='prepaid')
    THEN 'prepaid' WHEN EXISTS (SELECT 1 FROM resolve_meter_plans WHERE workspace_id=$2 AND subscription_id IS NOT NULL) THEN 'metered' ELSE 'demo' END ON CONFLICT (case_id) DO NOTHING`,
    [caseId, ws, revision],
  );
}
export async function startPack(
  ws: string,
  vendor: string,
  key: string,
  origin: string,
) {
  if (!/^[a-zA-Z0-9-]{16,64}$/.test(key))
    throw new Error("Invalid purchase key.");
  if((await q("SELECT 1 FROM resolve_meter_plans WHERE workspace_id=$1 AND subscription_id IS NOT NULL",[ws])).length) throw new Error("This workspace already bills monthly for usage.");
  await requireVerifiedAccount();
  const order = ws + ":" + key;
  await q(
    "INSERT INTO resolve_pack_orders(id,workspace_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [order, ws],
  );
  const ref = `${origin}/w/${vendor}?step=collect`;
  const session = await stripe().checkout.sessions.create(
    {
      mode: "payment",
      allowed_payment_method_types: ["card"],
      client_reference_id: ws,
      metadata: { resolve_product: "investigations_v1", order },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: PACK.currency,
            unit_amount: PACK.amount,
            product_data: { name: "Resolve · five investigations" },
          },
        },
      ],
      success_url: ref + "&purchase={CHECKOUT_SESSION_ID}",
      cancel_url: ref,
    },
    { idempotencyKey: "pack-" + order },
  );
  if (session.livemode || !session.url)
    throw new Error("Sandbox Checkout is unavailable.");
  await q(
    "UPDATE resolve_pack_orders SET session_id=$2 WHERE id=$1 AND (session_id IS NULL OR session_id=$2)",
    [order, session.id],
  );
  return { url: session.url };
}
export function paidPack(
  s: Pick<
    Stripe.Checkout.Session,
    | "livemode"
    | "mode"
    | "payment_status"
    | "amount_total"
    | "currency"
    | "metadata"
  >,
) {
  return (
    !s.livemode &&
    s.mode === "payment" &&
    s.payment_status === "paid" &&
    s.amount_total === PACK.amount &&
    s.currency === PACK.currency &&
    s.metadata?.resolve_product === "investigations_v1"
  );
}
export async function fulfillPack(id: string, ws?: string) {
  if (!/^cs_test_[A-Za-z0-9]+$/.test(id))
    throw new Error("Invalid test Checkout session.");
  await requireVerifiedAccount();
  const s = await stripe().checkout.sessions.retrieve(id);
  if (!paidPack(s) || !s.client_reference_id || !s.metadata?.order)
    throw new Error("Resolve has not verified payment for this pack.");
  if (ws && ws !== s.client_reference_id)
    throw new Error("Purchase belongs to another workspace.");
  const rows = await q(
    `UPDATE resolve_pack_orders SET session_id=$1, fulfilled=true
    WHERE id=$2 AND workspace_id=$3 AND (session_id IS NULL OR session_id=$1) RETURNING id`,
    [s.id, s.metadata.order, s.client_reference_id],
  );
  if (!rows.length) throw new Error("No matching Resolve order.");
}
