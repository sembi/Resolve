import { describe, expect, it } from "vitest";
import {
  decide,
  validateAllocation,
  type Facts,
} from "../lib/collections/watch";
import { paidPack } from "../lib/collections/billing";
const open: Facts = {
  invoice: "INV-1",
  customer: "Buyer",
  state: "open",
  balance: 90000,
  due: "2026-12-04",
};
describe("collections decisions", () => {
  it("drafts only when due and releases a missed promise after the promised date", () => {
    expect(decide(open, "2026-12-03").action).toBe("wait");
    expect(decide(open, "2026-12-05").action).toBe("remind");
    expect(
      decide({ ...open, promised: "2026-12-07" }, "2026-12-07").action,
    ).toBe("wait");
    expect(
      decide({ ...open, promised: "2026-12-07" }, "2026-12-08").action,
    ).toBe("remind");
  });
  it("pauses outreach on drafts, disputes, reported funds and scheduled retries", () => {
    for (const change of [
      { state: "draft" as const },
      { disputed: true },
      { retry: "2026-12-09" },
      { paymentReported: true },
    ])
      expect(decide({ ...open, ...change }, "2026-12-05").action).not.toBe(
        "remind",
      );
    expect(decide({ ...open, unapplied: 150000 }, "2026-12-05").action).toBe(
      "reconcile",
    );
    expect(
      decide({ ...open, state: "paid", balance: 0 }, "2026-12-05").action,
    ).toBe("closed");
  });
  it("allocates only a settled transfer in the right currency to known open invoices", () => {
    const advice = {
      transfer_reference: "RC-1",
      currency: "USD",
      allocations: [
        { invoice_ref: "A", amount_minor: 900 },
        { invoice_ref: "B", amount_minor: 600 },
      ],
    };
    const bank = {
      transfer_reference: "RC-1",
      currency: "USD",
      settled_minor: 1500,
      status: "settled",
    };
    expect(validateAllocation(advice, bank, { A: 900, B: 600 })).toBe(true);
    for (const invalid of [
      { settled_minor: 1200 },
      { status: "pending" },
      { currency: "EUR" },
      { transfer_reference: "RC-2" },
    ])
      expect(
        validateAllocation(advice, { ...bank, ...invalid }, { A: 900, B: 600 }),
      ).toBe(false);
    expect(validateAllocation(advice, bank, { A: 900, B: 100 })).toBe(false);
  });
  it("fulfills only a fully paid Resolve sandbox pack", () => {
    const good = {
      livemode: false,
      mode: "payment" as const,
      payment_status: "paid" as const,
      amount_total: 500,
      currency: "usd",
      metadata: { resolve_product: "investigations_v1" },
    };
    expect(paidPack(good)).toBe(true);
    for (const bad of [
      { livemode: true },
      { amount_total: 0 },
      { currency: "eur" },
      { payment_status: "unpaid" as const },
      { metadata: null },
    ])
      expect(paidPack({ ...good, ...bad })).toBe(false);
  });
});
