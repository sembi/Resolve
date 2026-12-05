import { describe, expect, it } from "vitest";
import { FileStore } from "../lib/sources/store";
import { fixtureInvoice, runCase } from "../lib/engine/run";
import { loadPlayable } from "../lib/events";
import { creditNoteParams } from "../lib/cases";

/** Live audit, Dec 5: Stripe rejected "You may only specify one of these parameters: description, invoice_line_item." */
describe("credit note request", () => {
  it("targets the metered line by ID with no line description; the explanation is in the memo", async () => {
    const raw = new FileStore();
    const r = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [loadPlayable("fixtures/inputs/NQ.jsonl", 1)] });
    const p = creditNoteParams({ caseId: "case-x", revision: 2, key: "resolve-case-x-rev2", actor: "judge:1", invoiceId: "in_test", lineItemId: "il_test", amount: 240_000, r });
    expect(p.lines).toEqual([{ type: "invoice_line_item", invoice_line_item: "il_test", amount: 240_000 }]);
    expect(p.lines[0]).not.toHaveProperty("description");
    expect(p.memo).toMatch(/1,200 × \$2\.00/);
    expect(p.memo.length).toBeLessThanOrEqual(500);
    expect(p.metadata.idempotency_key).toBe("resolve-case-x-rev2");
  });
});
