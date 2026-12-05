import { describe, expect, it } from "vitest";
import { FileStore } from "../lib/sources/store";
import { fixtureInvoice, runCase } from "../lib/engine/run";
import { loadPlayable } from "../lib/events";
import { baseFacts, executeEvidence, type EvidenceContext } from "../lib/assistant/evidence";
import { checkReply } from "../lib/assistant/guard";
import { ensureAmountEvidence, templatePlan } from "../lib/assistant/planner";

/** Audit fix 2: an amount-owed answer must agree with the AR reconciliation (displayed vs supported vs applied). */
const raw = new FileStore();
const pending = { credit_posted_minor: 0, credit_simulated: false, balance_minor: 0, paid: false, credit_pending: true };

async function ctxFor(ref: "LIN-884" | "INV-NQ-11", money: EvidenceContext["money"]): Promise<EvidenceContext> {
  const file = ref === "LIN-884" ? "fixtures/inputs/GP.jsonl" : "fixtures/inputs/NQ.jsonl";
  const ev = loadPlayable(file, 1);
  const result = await runCase({ raw, invoice: await fixtureInvoice(raw, ref), events: [ev] });
  return { raw, result, revision: 1, events: [ev], seller: ref === "LIN-884" ? "Tideway Linen" : "Relaydesk", money };
}
async function facts(ctx: EvidenceContext, question: string) {
  const plan = templatePlan({ seller: ctx.seller, invoice_ref: ctx.result.invoice.invoice_ref, question, history: [], known_tickets: [], first_turn: true, identity_verified: true });
  const ev = await executeEvidence(plan.evidence_requests, ctx);
  return [...baseFacts(ctx), ...ev.flatMap((e) => e.facts)];
}
const COMPOUND = "Do empty-cart pickups count under our Grand Pier agreement? How much should Harborlight pay for the signed clean-cart deliveries?";

describe("Tideway upcoming bill: payable amount", () => {
  it("reconciliation fact before approval: $3,000 shown, 108 × $25 = $2,700 supported, $300 awaiting review", async () => {
    const ctx = await ctxFor("LIN-884", { ...pending, balance_minor: 300_000 });
    const f = await facts(ctx, COMPOUND);
    const b3 = f.find((x) => x.id === "B3")!;
    expect(b3.text).toBe("The draft shows $3,000.00. Your agreement covers 108 signed deliveries at $25.00 each, or $2,700.00. The proposed $300.00 reduction is awaiting review.");
    expect(b3.recon).toMatchObject({ displayed_minor: 300_000, supported_minor: 270_000, state: "pending", draft: true });
  });
  it("rejects the audited $3,000-for-120-scans answer and its paraphrases; accepts the grounded answer", async () => {
    const f = await facts(await ctxFor("LIN-884", { ...pending, balance_minor: 300_000 }), COMPOUND);
    const bad = [
      "Empty-cart pickups are included at no charge. Harborlight should pay $3,000.00 for 120 billing scans.",
      "Harborlight owes $3,000.00 for this bill.",
      "The amount to pay is $3,000.00.",
    ];
    for (const r of bad) expect(checkReply(r, f, [COMPOUND]).passed, r).toBe(false);
    const good = "Empty-cart pickups are included at no charge. The draft shows $3,000.00. Your agreement covers 108 signed deliveries at $25.00 each, or $2,700.00. The proposed $300.00 reduction is awaiting review.";
    expect(checkReply(good, f, [COMPOUND]).problems).toEqual([]);
  });
  it("after approval: the draft is corrected to $2,700 and $3,000 is no longer payable", async () => {
    const ctx = await ctxFor("LIN-884", { credit_posted_minor: 30_000, credit_simulated: true, balance_minor: 270_000, paid: false, credit_pending: false });
    const f = await facts(ctx, "How much do we pay now?");
    expect(f.find((x) => x.id === "B3")!.text).toMatch(/^The draft has been corrected to \$2,700\.00 \(simulated; not issued yet\)/);
    expect(checkReply("You should pay $3,000.00.", f, []).passed).toBe(false);
    // The reply observed in the walkthrough after approval: the draft no longer "currently shows" $3,000.
    expect(checkReply("The draft bill currently shows $3,000 for 120 billing scans, but only 108 signed clean-cart deliveries at $25 each are covered by your agreement, totaling $2,700.", f, []).passed).toBe(false);
    expect(checkReply("The draft has been corrected to $2,700.00, so you will pay $2,700.00 when it is issued. It showed $3,000.00 before.", f, []).problems).toEqual([]);
  });
});

describe("Relaydesk issued invoice: payable amount", () => {
  it("pending: $12,000 currently due is allowed with the supported $9,600; $9,600 as due now is not", async () => {
    const f = await facts(await ctxFor("INV-NQ-11", { ...pending, balance_minor: 1_200_000 }), "How much do we owe?");
    expect(f.find((x) => x.id === "B3")!.text).toBe("The invoice shows $12,000.00. The records support 4,800 billable resolutions at $2.00 each, or $9,600.00. The proposed $2,400.00 credit is awaiting review.");
    expect(checkReply("You owe $12,000.00 today.", f, []).passed).toBe(false);
    expect(checkReply("You owe $9,600.00 now.", f, []).passed).toBe(false);
    expect(checkReply("The invoice still shows $12,000.00 due. The records support 4,800 billable resolutions at $2.00 each, or $9,600.00; if the $2,400.00 credit is approved and posted, the balance would be $9,600.00.", f, []).problems).toEqual([]);
  });
  it("after posting: $12,000 as payable fails, $9,600 due passes", async () => {
    const f = await facts(await ctxFor("INV-NQ-11", { credit_posted_minor: 240_000, credit_simulated: false, balance_minor: 960_000, paid: false, credit_pending: false }), "What do we owe now?");
    expect(checkReply("You still owe $12,000.00.", f, []).passed).toBe(false);
    expect(checkReply("The $2,400.00 credit has been posted, so $9,600.00 is due. The original invoice was $12,000.00.", f, []).problems).toEqual([]);
  });
  it("amount questions always read the verified usage count", () => {
    expect(ensureAmountEvidence("how much should we pay?", [{ kind: "contract_clause", clause: "§3" }]).map((r) => r.kind)).toEqual(["usage_summary", "contract_clause"]);
    expect(ensureAmountEvidence("which workspace?", [{ kind: "account_scope" }]).map((r) => r.kind)).toEqual(["account_scope"]);
  });
});
