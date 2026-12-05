import { q } from "../db/pool";
import { requireVerifiedAccount, stripe } from "../stripe/client";

const EVENT = "resolve_completed_investigation_v1";
const LOOKUP = "resolve_investigation_monthly_usd_v1";
interface Proof {
  checked: string;
  usage: number;
  amount: number | null;
  quantity: number | null;
  invoice: string | null;
  periodStart: number;
  periodEnd: number;
}
interface Plan {
  account_id: string;
  customer_id: string | null;
  price_id: string;
  meter_id: string;
  subscription_id: string | null;
  evidence: Proof | null;
}
export async function getPlan(ws: string) {
  return (
    await q<Plan>("SELECT * FROM resolve_meter_plans WHERE workspace_id=$1", [
      ws,
    ])
  )[0];
}
/** The workspace's billing contact: the email its judge signed in (and purchased) with. */
async function billingEmail(ws: string) {
  const r = (await q<{ email: string }>("SELECT j.email FROM workspaces w JOIN judges j ON j.id=w.judge_id WHERE w.id=$1", [ws]))[0];
  if (!r?.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) throw new Error("This workspace has no valid billing email for monthly invoices.");
  return r.email;
}

export async function enableMeteredPlan(ws: string, vendor: string) {
  const account = await requireVerifiedAccount();
  const st = stripe();
  let plan = await getPlan(ws);
  if (plan && plan.account_id !== account)
    throw new Error("Plan belongs to another test account.");
  if (plan?.subscription_id) return;
  if (!plan) {
    let price = (
      await st.prices.list({ lookup_keys: [LOOKUP], active: true, limit: 1 })
    ).data[0];
    let meter;
    for await (const m of st.billing.meters.list({ status: "active" }))
      if (m.event_name === EVENT) {
        meter = m;
        break;
      }
    if (!meter)
      meter = await st.billing.meters.create(
        {
          event_name: EVENT,
          display_name: "Resolve completed investigations",
          default_aggregation: { formula: "sum" },
          customer_mapping: {
            type: "by_id",
            event_payload_key: "stripe_customer_id",
          },
          value_settings: { event_payload_key: "value" },
        },
        { idempotencyKey: "resolve-meter-" + account + "-investigations-v1" },
      );
    if (
      meter.livemode ||
      meter.default_aggregation.formula !== "sum" ||
      meter.value_settings?.event_payload_key !== "value" ||
      meter.customer_mapping?.event_payload_key !== "stripe_customer_id"
    )
      throw new Error("The investigation meter settings do not match.");
    if (!price)
      price = await st.prices.create(
        {
          lookup_key: LOOKUP,
          currency: "usd",
          unit_amount: 100,
          product_data: { name: "Resolve investigations" },
          recurring: {
            interval: "month",
            usage_type: "metered",
            meter: meter.id,
          },
        },
        { idempotencyKey: "resolve-price-" + account + "-investigations-v1" },
      );
    if (
      price.livemode ||
      price.unit_amount !== 100 ||
      price.currency !== "usd" ||
      price.recurring?.interval !== "month" ||
      price.recurring.meter !== meter.id
    )
      throw new Error("Unexpected investigation price.");
    await q(
      "INSERT INTO resolve_meter_plans(workspace_id,account_id,price_id,meter_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [ws, account, price.id, meter.id],
    );
    plan = await getPlan(ws);
  }
  if (!plan || plan.account_id !== account)
    throw new Error("Missing verified plan.");
  // `collection_method=send_invoice` needs a customer email. New subscribers get the workspace billing email; a
  // subscriber created by an earlier attempt without one is updated in place (retries never create a second one).
  const email = await billingEmail(ws);
  if (!plan.customer_id) {
    const customer = await st.customers.create(
      {
        name: vendor + " · Resolve demo AR team",
        email,
        metadata: { resolve_workspace: ws, role: "resolve_subscriber" },
      },
      { idempotencyKey: "resolve-usage-customer-v2-" + ws },
    );
    if (customer.livemode) throw new Error("Test customer required.");
    await q(
      "UPDATE resolve_meter_plans SET customer_id=COALESCE(customer_id,$2) WHERE workspace_id=$1",
      [ws, customer.id],
    );
    plan = await getPlan(ws);
  } else {
    const existing = await st.customers.retrieve(plan.customer_id);
    if (existing.deleted) throw new Error("The subscriber was deleted in Stripe; reset this workspace's plan.");
    if (existing.livemode) throw new Error("Test customer required.");
    if (!existing.email) await st.customers.update(plan.customer_id, { email });
  }
  if (!plan?.customer_id) throw new Error("Subscriber is missing.");
  // An earlier attempt may have created the subscription before its ID was stored.
  const prior = (await st.subscriptions.list({ customer: plan.customer_id, status: "active", limit: 10 })).data
    .find((x) => x.metadata?.resolve_workspace === ws && x.metadata?.role === "resolve_usage_plan");
  if (prior) {
    await q("UPDATE resolve_meter_plans SET subscription_id=$2 WHERE workspace_id=$1 AND subscription_id IS NULL", [ws, prior.id]);
    return;
  }
  const sub = await st.subscriptions.create(
    {
      customer: plan.customer_id,
      items: [{ price: plan.price_id }],
      collection_method: "send_invoice",
      days_until_due: 14,
      metadata: { resolve_workspace: ws, role: "resolve_usage_plan" },
    },
    // v2 key: the first attempt's key stored Stripe's "valid email" error for 24 hours.
    { idempotencyKey: "resolve-usage-subscription-v2-" + ws + "-" + plan.customer_id },
  );
  if (
    sub.livemode ||
    sub.customer !== plan.customer_id ||
    sub.status !== "active"
  )
    throw new Error("Test subscription is not active.");
  await q(
    "UPDATE resolve_meter_plans SET subscription_id=$2 WHERE workspace_id=$1 AND (subscription_id IS NULL OR subscription_id=$2)",
    [ws, sub.id],
  );
}

export async function usageCounts(ws: string) {
  return (
    await q<{ recorded: number; accepted: number }>(
      "SELECT count(*)::int recorded,count(reported_at)::int accepted FROM investigation_usage WHERE workspace_id=$1 AND kind='metered'",
      [ws],
    )
  )[0];
}
export async function reportUsage(ws: string) {
  const plan = await getPlan(ws);
  if (!plan?.subscription_id || !plan.customer_id) return;
  if ((await requireVerifiedAccount()) !== plan.account_id)
    throw new Error("Wrong test account.");
  const due = await q<{ case_id: string; ts: number; in_window: boolean }>(
    `UPDATE investigation_usage SET attempted_at=COALESCE(attempted_at,now())
    WHERE workspace_id=$1 AND kind='metered' AND reported_at IS NULL
    RETURNING case_id,floor(extract(epoch from created_at))::int ts,(now()-attempted_at<interval '23 hours') in_window`,
    [ws],
  );
  for (const row of due) {
    if (!row.in_window)
      throw new Error(
        "Usage needs operator reconciliation before replay beyond Stripe’s deduplication window.",
      );
    const identifier = "resolve-investigation-" + row.case_id;
    const result = await stripe().billing.meterEvents.create(
      {
        event_name: EVENT,
        identifier,
        timestamp: row.ts,
        payload: { stripe_customer_id: plan.customer_id, value: "1" },
      },
      { idempotencyKey: identifier },
    );
    if (result.livemode || result.identifier !== identifier)
      throw new Error("Meter acknowledgement did not match.");
    await q(
      "UPDATE investigation_usage SET reported_at=COALESCE(reported_at,now()) WHERE workspace_id=$1 AND case_id=$2",
      [ws, row.case_id],
    );
  }
}

export async function readUsageProof(ws: string) {
  await reportUsage(ws);
  const plan = await getPlan(ws);
  if (!plan?.subscription_id || !plan.customer_id)
    throw new Error("Enable the metered plan first.");
  const st = stripe();
  const sub = await st.subscriptions.retrieve(plan.subscription_id);
  const item = sub.items.data.find((i) => i.price.id === plan.price_id);
  if (sub.livemode || sub.customer !== plan.customer_id || !item)
    throw new Error("Subscription scope mismatch.");
  const start = item.current_period_start,
    end = item.current_period_end;
  let usage = 0;
  for await (const u of st.billing.meters.listEventSummaries(plan.meter_id, {
    customer: plan.customer_id,
    start_time: Math.floor(start / 60) * 60,
    end_time: Math.ceil(end / 60) * 60,
  }))
    usage += u.aggregated_value;
  const preview = await st.invoices.createPreview({ subscription: sub.id });
  if (preview.livemode || preview.customer !== plan.customer_id)
    throw new Error("Preview scope mismatch.");
  const line = preview.lines.data.find(
    (l) =>
      l.pricing?.price_details?.price === plan.price_id &&
      l.parent?.subscription_item_details?.subscription_item === item.id,
  );
  const evidence: Proof = {
    checked: new Date().toISOString(),
    usage,
    quantity: line?.quantity ?? null,
    amount: line?.amount ?? null,
    invoice: preview.id,
    periodStart: start,
    periodEnd: end,
  };
  await q(
    "UPDATE resolve_meter_plans SET evidence=$2,updated_at=now() WHERE workspace_id=$1",
    [ws, JSON.stringify(evidence)],
  );
}
