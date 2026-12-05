import { describe, expect, it } from "vitest";
import { buildActivity, type ActivityInput } from "../lib/stripe/activity";

const base: ActivityInput = {
  live: true,
  invoice: { id: "in_test1", number: "RD-0001", total: 1200000, quantity: 6000, unit_amount: 200, status: "open", livemode: false, hosted_url: "https://invoice.stripe.com/i/x", line_item_id: "il_1", subscription_id: "sub_1" },
  prep: { meter_id: "mtr_1", aggregated_units: 6000, batches: 6, clock_id: "clock_1", strategy: "test_clock" },
  approvals: [], replays: 0, payments: [], webhooks: [], proposed: 240000,
};
const credit = { status: "applied", amount_minor: 240000, credit_note_id: "cn_1", approved_at: "2026-12-05T10:00:00Z", detail: { credit_note_number: "CN-1", livemode: false, amount_remaining: 960000 } };

describe("Stripe activity", () => {
  it("shows the real metered invoice and waits for approval before any credit", () => {
    const a = buildActivity(base);
    expect(a.steps.map((s) => s.key)).toEqual(["meter", "invoice", "credit", "payment", "webhook"]);
    expect(a.steps[0].detail).toMatch(/6,000 units aggregated by Stripe from 6 billing-outbox batches/);
    expect(a.steps[1].detail).toMatch(/6,000 units × \$2\.00 metered line = \$12,000\.00/);
    expect(a.steps[1].detail).toMatch(/livemode=false/);
    expect(a.steps[2]).toMatchObject({ state: "current", title: "Credit note waiting for AR approval" });
    expect(a.balance).toEqual({ total: 1200000, credited: 0, paid: 0, remaining: 1200000 });
    expect(a.steps[1].refs[0]).toMatchObject({ id: "in_test1", href: "https://dashboard.stripe.com/test/invoices/in_test1" });
  });

  it("one credit note, replayed approvals and webhooks change nothing, $9,600 paid closes the balance", () => {
    const a = buildActivity({ ...base, approvals: [credit], replays: 2,
      payments: [{ status: "succeeded", amount_minor: 960000, payment_ref: "pi_1", verified: true, via: "webhook", event_id: "evt_1", created_at: "2026-12-05T10:05:00Z", detail: null }],
      webhooks: [{ event_id: "evt_1", type: "invoice.paid", received_at: "2026-12-05T10:05:00Z", livemode: false, outcome: { handled: true, duplicates: 1 } }] });
    expect(a.steps[2]).toMatchObject({ state: "done", title: "Credit note issued · CN-1" });
    expect(a.steps[2].note).toMatch(/replayed 2× · same idempotency key, no second credit note/);
    expect(a.steps[3]).toMatchObject({ state: "done", title: "Payment succeeded" });
    expect(a.steps[3].detail).toMatch(/\$9,600\.00/);
    expect(a.steps[4].detail).toMatch(/1 redelivery ignored/);
    expect(a.balance).toEqual({ total: 1200000, credited: 240000, paid: 960000, remaining: 0 });
  });

  it("a failed payment leaves the remaining amount open", () => {
    const a = buildActivity({ ...base, approvals: [credit],
      payments: [{ status: "failed", amount_minor: null, payment_ref: null, verified: true, via: "webhook", event_id: "evt_2", created_at: "2026-12-05T10:05:00Z", detail: null }],
      webhooks: [{ event_id: "evt_2", type: "invoice.payment_failed", received_at: "2026-12-05T10:05:00Z", livemode: false, outcome: null }] });
    expect(a.steps[3]).toMatchObject({ state: "failed", title: "Payment failed" });
    expect(a.steps[3].detail).toMatch(/\$9,600\.00 remaining/);
    expect(a.steps[4].state).toBe("failed");
    expect(a.balance?.remaining).toBe(960000);
  });

  it("a Stripe-rejected credit is shown as failed with the full balance still open", () => {
    const a = buildActivity({ ...base, approvals: [{ status: "failed", amount_minor: 240000, credit_note_id: null, approved_at: "2026-12-05T10:00:00Z", detail: { error: "You may only specify one of these parameters" } }] });
    expect(a.steps[2]).toMatchObject({ state: "failed", title: "Credit note failed in Stripe" });
    expect(a.balance?.remaining).toBe(1200000);
  });

  it("sample mode is marked simulated and carries no Stripe IDs or links", () => {
    const a = buildActivity({ ...base, live: false, invoice: { total: 1200000 }, prep: null,
      approvals: [{ ...credit, status: "simulated_applied", credit_note_id: null, detail: { simulated: true } }] });
    expect(a.live).toBe(false);
    expect(a.steps.find((s) => s.key === "webhook")).toBeUndefined();
    expect(a.steps.flatMap((s) => s.refs)).toEqual([]);
    expect(a.steps[2].title).toBe("Credit recorded (simulated)");
    expect(a.hosted_url).toBeUndefined();
  });
});
