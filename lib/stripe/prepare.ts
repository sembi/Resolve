import { randomBytes } from "node:crypto";
import type Stripe from "stripe";
import { getState, q, setState } from "../db/pool";
import { PgStore } from "../db/pgStore";
import { fixtureInvoice, runCase } from "../engine/run";
import { ScopedStore } from "../sources/store";
import { getObject, requireVerifiedAccount, saveObject, stripe } from "./client";

export const LIVE_INVOICE_REF = "INV-NQ-11";
const METER_EVENT = "resolve_ticket_outcome";
const PRICE_LOOKUP = "relaydesk_ticket_outcome_usd_200_v1";

export type Strategy = "test_clock" | "cycle_reset";
export type PrepStep = "start" | "catalog" | "customer" | "report_usage" | "await_usage" | "close_period" | "await_clock" | "finalize" | "done";

export interface PrepState {
  run_id: string;
  /** Pool slot this run prepares (judge invoices). Absent = the operator's showcase run, bound to its own thread. */
  slot?: string;
  strategy: Strategy;
  step: PrepStep;
  status: "working" | "waiting" | "done" | "failed";
  message: string;
  log: { at: string; msg: string }[];
  account_id?: string;
  meter_id?: string; product_id?: string; price_id?: string;
  clock_id?: string; customer_id?: string; subscription_id?: string;
  period_start?: number; period_end?: number;
  tenant?: string; tenant_via?: string;
  bound_case?: string;
  batches?: { key: string; units: number; first: string; last: string }[];
  expected_units?: number;
  aggregated_units?: number; preview_units?: number;
  invoice_id?: string; line_item_id?: string; hosted_invoice_url?: string; invoice_number?: string;
  polls?: number;
  updated_at: string;
}

const now = () => Math.floor(Date.now() / 1000);
const isoNow = () => new Date().toISOString();

const stateKey = (slot?: string) => (slot ? `stripe_prepare:${slot}` : "stripe_prepare");
export async function getPrep(slot?: string): Promise<PrepState | undefined> {
  return getState<PrepState>(stateKey(slot));
}

async function save(s: PrepState, msg?: string) {
  s.updated_at = isoNow();
  if (msg) { s.message = msg; s.log = [...s.log, { at: s.updated_at, msg }].slice(-40); }
  await setState(stateKey(s.slot), s);
  if (s.slot) await q("UPDATE sandbox_pool SET status=CASE WHEN status IN ('claimed','ready') THEN status WHEN $2='failed' THEN 'failed' ELSE 'preparing' END, updated_at=now() WHERE slot=$1", [s.slot, s.status]);
  return s;
}

/** Start (or restart) an explicit preparation run. Never called on page load or deploy. */
export async function startPrep(strategy: Strategy, force: boolean, slot?: string): Promise<PrepState> {
  const existing = await getPrep(slot);
  if (existing && existing.status !== "failed" && !force) return existing;
  if (!slot) {
    const bound = await getObject(`invoice:${LIVE_INVOICE_REF}`);
    if (bound && !force) throw new Error(`A demo invoice is already bound (${bound.stripe_id}). Use "start a fresh run" to replace it.`);
  }
  const s: PrepState = { run_id: randomBytes(4).toString("hex"), slot, strategy, step: "start", status: "working", message: "", log: [], updated_at: isoNow() };
  return save(s, `Run ${s.run_id} started (${strategy === "test_clock" ? "test clock" : "billing-cycle reset"})`);
}

function meteredLine(inv: Stripe.Invoice, priceId: string) {
  return inv.lines.data.find((l) => {
    const p = l.pricing?.price_details?.price;
    return (typeof p === "string" ? p : p?.id) === priceId;
  });
}

/** Execute one bounded step of the preparation state machine. Safe to call repeatedly. */
export async function advancePrep(slot?: string): Promise<PrepState> {
  const s = await getPrep(slot);
  if (!s) throw new Error("No preparation run. Start one first.");
  if (s.status === "done" || s.status === "failed") return s;
  try {
    const account = await requireVerifiedAccount();
    if (s.account_id && s.account_id !== account) throw new Error("Stripe account changed during the run");
    s.account_id = account;
    const st = stripe();
    switch (s.step) {
      case "start": {
        // Resolve the scoped tenant from independent source records, then read only its billing outbox.
        const raw = new PgStore();
        const r = await runCase({ raw, invoice: await fixtureInvoice(raw, LIVE_INVOICE_REF), events: [] });
        if (r.identity.status !== "verified" || !r.identity.scope) throw new Error(`Identity not verified for ${LIVE_INVOICE_REF}: ${r.identity.hold_reason}`);
        const scoped = new ScopedStore(raw, r.invoice.seller);
        scoped.grant(r.identity.scope.value, r.identity.scope.via);
        const rows = (await scoped.rows("product.billing_outbox", { tenant_id: r.identity.scope.value }))
          .filter((x) => String(x.occurred_at) >= r.invoice.period_start && String(x.occurred_at) < r.invoice.period_end_exclusive && x.meter_name === r.invoice.meter_name);
        const byDay = new Map<string, { units: number; ids: string[] }>();
        for (const x of rows) {
          const d = String(x.occurred_at).slice(0, 10);
          const b = byDay.get(d) ?? { units: 0, ids: [] };
          b.units += Number(x.units); b.ids.push(String(x.emission_id));
          byDay.set(d, b);
        }
        s.batches = [...byDay.entries()].sort().map(([d, b]) => ({ key: d, units: b.units, first: b.ids[0], last: b.ids[b.ids.length - 1] }));
        s.expected_units = s.batches.reduce((a, b) => a + b.units, 0);
        s.tenant = r.identity.scope.value; s.tenant_via = r.identity.scope.via;
        s.step = "catalog";
        return save(s, `Scoped outbox for ${s.tenant} (via ${s.tenant_via}): ${s.expected_units} units in ${s.batches.length} daily batches`);
      }
      case "catalog": {
        let meter: string | undefined = (await getObject("meter:ticket_outcome"))?.stripe_id;
        if (meter) { try { const m = await st.billing.meters.retrieve(meter); if (m.status !== "active") meter = undefined; } catch { meter = undefined; } }
        if (!meter) {
          for await (const m of st.billing.meters.list({ status: "active", limit: 100 })) if (m.event_name === METER_EVENT) { meter = m.id; break; }
        }
        if (!meter) {
          const m = await st.billing.meters.create({ display_name: "Relaydesk ticket outcomes", event_name: METER_EVENT, default_aggregation: { formula: "sum" },
            customer_mapping: { type: "by_id", event_payload_key: "stripe_customer_id" }, value_settings: { event_payload_key: "value" } }, { idempotencyKey: `resolve-meter-${account}-v1` });
          meter = m.id;
        }
        await saveObject("meter:ticket_outcome", "billing.meter", meter, account, false);
        let price = (await st.prices.list({ lookup_keys: [PRICE_LOOKUP], active: true, limit: 1 })).data[0];
        if (!price) {
          const product = await st.products.create({ name: "Relaydesk support-agent outcome", metadata: { seller: "Relaydesk", unit: "distinct autonomous ticket resolution" } }, { idempotencyKey: `resolve-product-${account}-v1` });
          price = await st.prices.create({ product: product.id, currency: "usd", unit_amount: 200, billing_scheme: "per_unit", lookup_key: PRICE_LOOKUP,
            recurring: { interval: "month", usage_type: "metered", meter }, nickname: "$2 per ticket outcome (metered)" }, { idempotencyKey: `resolve-price-${account}-v1` });
        }
        if (price.livemode) throw new Error("Price is livemode");
        if (price.unit_amount !== 200 || price.recurring?.usage_type !== "metered" || price.recurring?.meter !== meter) throw new Error("Existing price does not match the metered $2 configuration");
        s.meter_id = meter; s.price_id = price.id; s.product_id = typeof price.product === "string" ? price.product : price.product.id;
        await saveObject("price:ticket_outcome", "price", price.id, account, false);
        s.step = "customer";
        return save(s, `Meter ${meter} (sum, event ${METER_EVENT}) and metered price ${price.id} ($2.00/unit, monthly) ready`);
      }
      case "customer": {
        // Each sub-step persists its ID before the next one, so "Retry failed step" reuses what already exists.
        if (s.strategy === "test_clock" && !s.clock_id) {
          const c = await st.testHelpers.testClocks.create({ frozen_time: now(), name: `Resolve ${s.run_id}` }, { idempotencyKey: `resolve-clock-${s.run_id}` });
          s.clock_id = c.id;
          await save(s, `Test clock ${c.id} created`);
        }
        if (!s.customer_id) {
          const cust = await st.customers.create({
            name: "North Quay UK Billing", email: "ap@north-quay-uk.example", description: "Logical alias sandbox-alias-702 (synthetic demo buyer)", test_clock: s.clock_id,
            metadata: { seller: "Relaydesk", erp_debtor_id: "AR-1844", logical_alias: "sandbox-alias-702", invoice_ref: LIVE_INVOICE_REF, resolve_run: s.run_id },
          }, { idempotencyKey: `resolve-customer-${s.run_id}-v2` });
          if (cust.livemode) throw new Error("livemode customer created — aborting");
          s.customer_id = cust.id;
          await saveObject(s.slot ? `customer:sandbox-alias-702:${s.slot}` : `customer:sandbox-alias-702`, "customer", cust.id, account, false, { run: s.run_id });
          await save(s, `Customer ${cust.id} created${s.clock_id ? ` on test clock ${s.clock_id}` : ""}`);
        }
        const sub = await st.subscriptions.create({
          customer: s.customer_id, items: [{ price: s.price_id! }], collection_method: "send_invoice", days_until_due: 30,
          metadata: { seller: "Relaydesk", invoice_ref: LIVE_INVOICE_REF, resolve_run: s.run_id },
        }, { idempotencyKey: `resolve-sub-${s.run_id}` });
        if (sub.livemode) throw new Error("livemode subscription created — aborting");
        const item = sub.items.data[0];
        s.subscription_id = sub.id;
        s.period_start = item.current_period_start; s.period_end = item.current_period_end;
        s.step = "report_usage";
        return save(s, `Subscription ${sub.id} (send_invoice, 30 days) created; period ${new Date(s.period_start * 1000).toISOString()} → ${new Date(s.period_end * 1000).toISOString()}`);
      }
      case "report_usage": {
        const done = new Set((await q<{ batch_key: string }>("SELECT batch_key FROM meter_reports WHERE batch_key LIKE $1 AND status='reported'", [`${s.run_id}:%`])).map((r) => r.batch_key));
        const pending = s.batches!.filter((b) => !done.has(`${s.run_id}:${b.key}`)).slice(0, 10);
        for (const b of pending) {
          const identifier = `resolve-${s.run_id}-${b.key}`;
          const ts = Math.max(s.period_start! + 1, now() - 5);
          await st.billing.meterEvents.create({ event_name: METER_EVENT, identifier, timestamp: ts, payload: { stripe_customer_id: s.customer_id!, value: String(b.units) } }, { idempotencyKey: identifier });
          await q(`INSERT INTO meter_reports(batch_key,identifier,units,emission_ids_first,emission_ids_last,status,reported_at) VALUES($1,$2,$3,$4,$5,'reported',now())
            ON CONFLICT (batch_key) DO UPDATE SET status='reported', reported_at=now()`, [`${s.run_id}:${b.key}`, identifier, b.units, b.first, b.last]);
        }
        const total = done.size + pending.length;
        if (total >= s.batches!.length) { s.step = "await_usage"; s.status = "waiting"; s.polls = 0; }
        return save(s, `Reported ${total}/${s.batches!.length} outbox batches to meter ${s.meter_id}`);
      }
      case "await_usage": {
        s.polls = (s.polls ?? 0) + 1;
        const start = Math.floor(s.period_start! / 60) * 60;
        const end = Math.ceil((now() + 120) / 60) * 60;
        let sum = 0;
        for await (const x of st.billing.meters.listEventSummaries(s.meter_id!, { customer: s.customer_id!, start_time: start, end_time: end })) sum += x.aggregated_value;
        s.aggregated_units = sum;
        try {
          const prev = await st.invoices.createPreview({ subscription: s.subscription_id! });
          s.preview_units = meteredLine(prev, s.price_id!)?.quantity ?? 0;
        } catch { /* preview may lag */ }
        if (sum === s.expected_units && s.preview_units === s.expected_units) {
          s.step = "close_period"; s.status = "working";
          return save(s, `Usage aggregated: meter summary ${sum}, upcoming invoice ${s.preview_units} units`);
        }
        if (sum > s.expected_units!) throw new Error(`Meter shows ${sum} units, more than the ${s.expected_units} reported. Stop and investigate.`);
        return save(s, `Waiting for Stripe to aggregate usage (poll ${s.polls}): summary ${sum}/${s.expected_units}, preview ${s.preview_units ?? "?"}`);
      }
      case "close_period": {
        if (s.strategy === "test_clock") {
          await st.testHelpers.testClocks.advance(s.clock_id!, { frozen_time: s.period_end! + 120 });
          s.step = "await_clock"; s.status = "waiting"; s.polls = 0;
          return save(s, `Advancing test clock ${s.clock_id} past the period end`);
        }
        await st.subscriptions.update(s.subscription_id!, { billing_cycle_anchor: { type: "now" }, proration_behavior: "none" }, { idempotencyKey: `resolve-cycle-${s.run_id}` });
        s.step = "finalize"; s.status = "working";
        return save(s, "Billing cycle reset: Stripe closes the current period and invoices the metered usage");
      }
      case "await_clock": {
        s.polls = (s.polls ?? 0) + 1;
        const c = await st.testHelpers.testClocks.retrieve(s.clock_id!);
        if (c.status === "ready") { s.step = "finalize"; s.status = "working"; return save(s, "Test clock advanced and ready"); }
        if (c.status === "internal_failure") throw new Error("Test clock advancement failed");
        return save(s, `Waiting for test clock (${c.status}, poll ${s.polls})`);
      }
      case "finalize": {
        const list = await st.invoices.list({ subscription: s.subscription_id!, limit: 10 });
        let inv = list.data.find((i) => meteredLine(i, s.price_id!) && (meteredLine(i, s.price_id!)!.quantity ?? 0) > 0);
        if (!inv) {
          s.polls = (s.polls ?? 0) + 1;
          if (s.polls > 30) throw new Error("No invoice with metered usage appeared for the closed period. Fail closed — no substitute line is created. Start a fresh run (try the other strategy).");
          s.status = "waiting";
          return save(s, `Waiting for the period invoice to be generated (poll ${s.polls})`);
        }
        s.status = "working";
        const line = meteredLine(inv, s.price_id!)!;
        if (line.quantity !== s.expected_units || line.amount !== s.expected_units! * 200 || inv.total !== s.expected_units! * 200)
          throw new Error(`Invoice ${inv.id} shows ${line.quantity} units / ${line.amount} — expected ${s.expected_units} units / ${s.expected_units! * 200}. Fail closed.`);
        if (inv.livemode) throw new Error("Invoice is livemode");
        if (inv.status === "draft") {
          await st.invoices.update(inv.id, {
            description: "November 2026 support-agent outcomes (fixture period). Sandbox billing period is set by the test clock / billing cycle.",
            metadata: { invoice_ref: LIVE_INVOICE_REF, seller: "Relaydesk", erp_debtor_id: "AR-1844", logical_period_start: "2026-11-01T00:00:00Z", logical_period_end_exclusive: "2026-12-01T00:00:00Z", meter_name: "ticket_outcome", resolve_run: s.run_id },
          });
          inv = await st.invoices.finalizeInvoice(inv.id, { auto_advance: false }, { idempotencyKey: `resolve-finalize-${s.run_id}` });
        }
        inv = await st.invoices.retrieve(inv.id);
        if (inv.status !== "open" || inv.amount_remaining !== s.expected_units! * 200 || inv.collection_method !== "send_invoice" || inv.livemode)
          throw new Error(`Invoice ${inv.id} is ${inv.status} with ${inv.amount_remaining} remaining — expected open/${s.expected_units! * 200}`);
        s.invoice_id = inv.id; s.line_item_id = line.id; s.hosted_invoice_url = inv.hosted_invoice_url ?? undefined; s.invoice_number = inv.number ?? undefined;
        const binding = { invoice_id: inv.id, account_id: account, line_item_id: line.id, customer_id: s.customer_id!, subscription_id: s.subscription_id, price_id: s.price_id, run_id: s.run_id, clock_id: s.clock_id };
        if (s.slot) {
          // Judge pool: the verified open invoice waits unclaimed until one judge's thread claims it atomically.
          await q("UPDATE sandbox_pool SET status='ready', invoice_id=$2, binding=$3, updated_at=now() WHERE slot=$1 AND status<>'claimed'", [s.slot, inv.id, JSON.stringify(binding)]);
        } else {
          await saveObject(`invoice:${LIVE_INVOICE_REF}`, "invoice", inv.id, account, false, { line_item_id: line.id, customer_id: s.customer_id, subscription_id: s.subscription_id, clock_id: s.clock_id, run_id: s.run_id, price_id: s.price_id });
          const { bindLiveThread } = await import("../cases");
          s.bound_case = (await bindLiveThread(binding, "setup")).case_id;
        }
        s.step = "done"; s.status = "done";
        return save(s, `Invoice ${inv.number ?? inv.id} finalized: OPEN, unpaid, ${line.quantity} metered units, $${(inv.total / 100).toFixed(2)} remaining`);
      }
      case "done":
        return s;
    }
  } catch (e) {
    s.status = "failed";
    return save(s, `Failed at ${s.step}: ${(e as Error).message}`);
  }
}

/** Retry the failed step of the current run (e.g. after a transient error or a fixed credential). */
export async function retryPrep(slot?: string): Promise<PrepState> {
  const s = await getPrep(slot);
  if (!s) throw new Error("No preparation run");
  if (s.status !== "failed") return s;
  s.status = "working";
  return save(s, `Retrying step ${s.step}`);
}
