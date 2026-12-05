import { describe, expect, it } from "vitest";
import {
  matchInbound,
  missingReceiptDecision,
  portalSamples,
} from "../lib/collections/portal";
import { decide, type Facts } from "../lib/collections/watch";

const nq = { invoice: "INV-NQ-11", debtor: "AR-1844", period: "2026-11" };
describe("normalizing buyer-side collection evidence", () => {
  it("matches Slack without an invoice number only to a unique debtor and period", () => {
    const [slack, email, portal, irish] = portalSamples.incoming;
    for (const message of [slack, email, portal])
      expect(matchInbound(message, "Relaydesk", [nq])).toEqual(nq);
    expect(
      matchInbound(slack, "Relaydesk", [nq, { ...nq, invoice: "INV-B" }]),
    ).toBeNull();
    expect(
      matchInbound(email, "Relaydesk", [nq, { ...nq, invoice: "INV-B" }]),
    ).toEqual(nq);
    expect(matchInbound(irish, "Relaydesk", [nq])).toBeNull();
    expect(matchInbound(slack, "Tideway Linen", [nq])).toBeNull();
  });
  it("reuses a receipt decision only on this buyer's verified portal lookup", () => {
    const invoice = portalSamples.invoices[1],
      check = portalSamples.checks[1];
    expect(missingReceiptDecision(invoice, check)).toContain("Ask AR");
    expect(missingReceiptDecision(invoice, check, "wait")).toMatch(/Wait/);
    expect(missingReceiptDecision(invoice, check, "draft")).toMatch(/draft/);
    for (const invalid of [
      { scope: "harbor-ap/v2" },
      { account: "sister" },
      { querySucceeded: false },
      { invoice: "wrong" },
    ])
      expect(
        missingReceiptDecision(invoice, { ...check, ...invalid }, "draft"),
      ).toMatch(/Verify/);
  });
  it("keeps an open receivable open for every AP-side status, including paid", () => {
    const f: Facts = {
      invoice: "S1",
      customer: "South Pier",
      state: "open",
      balance: 340000,
    };
    for (const status of [
      "rejected",
      "received",
      "approved",
      "payment_initiated",
      "paid",
    ] as const)
      expect(["review", "wait"]).toContain(
        decide({ ...f, portalStatus: status }, "2026-12-05").action,
      );
    expect(
      decide(
        { ...f, portalStatus: "paid", balance: 0, state: "paid" },
        "2026-12-05",
      ).action,
    ).toBe("closed");
  });
});
