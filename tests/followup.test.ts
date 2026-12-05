import { describe, expect, it } from "vitest";
import { FileStore } from "../lib/sources/store";
import { fixtureInvoice, runCase } from "../lib/engine/run";
import { loadPlayable } from "../lib/events";
import { baseFacts, executeEvidence, type EvidenceContext } from "../lib/assistant/evidence";
import { checkReply } from "../lib/assistant/guard";
import { ensureFollowUpEvidence, templatePlan } from "../lib/assistant/planner";
import { templateCompose } from "../lib/assistant/turn";

/**
 * Live audit, Dec 5: the buyer picked NQ-05532 and asked whether asking twice gives another $2. The buyer got a
 * template quoting the once-per-ticket clause instead of an answer about the credit. A repeat-credit follow-up must
 * read that ticket's verdict and the credit status, and the checked answer must say the excess is already included.
 */
const raw = new FileStore();
const QUESTION = "If I ask about NQ-05532 twice, do I get another $2?";
const FOLLOW_UP = "So do I get another $2 on top for that one?";

async function ctx(): Promise<EvidenceContext> {
  const ev = loadPlayable("fixtures/inputs/NQ.jsonl", 1);
  const result = await runCase({ raw, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [ev] });
  return { raw, result, revision: 1, events: [ev], seller: "Relaydesk", money: { credit_posted_minor: 0, credit_simulated: false, balance_minor: 1_200_000, paid: false, credit_pending: true } };
}

describe("repeat-credit follow-up", () => {
  it("reads the named or previously discussed ticket and the credit status", () => {
    expect(ensureFollowUpEvidence(QUESTION, [], [{ kind: "contract_clause", clause: "§2" }]).map((r) => r.kind)).toEqual(["ticket_example", "invoice_status", "contract_clause"]);
    const f = ensureFollowUpEvidence(FOLLOW_UP, ["NQ-04801", "NQ-05532"], []);
    expect(f[0]).toMatchObject({ kind: "ticket_example", ticket_id: "NQ-05532" });
    expect(ensureFollowUpEvidence("Which workspace was counted?", ["NQ-05532"], [{ kind: "account_scope" }])).toEqual([{ kind: "account_scope" }]);
  });

  it("the template (guard fallback) answers the financial question, not only the clause", async () => {
    const c = await ctx();
    const plan = templatePlan({ seller: "Relaydesk", invoice_ref: "INV-NQ-11", question: FOLLOW_UP, history: [], known_tickets: ["NQ-05532"], first_turn: false, identity_verified: true });
    const ev = await executeEvidence(plan.evidence_requests, c);
    const reply = templateCompose(plan, [...baseFacts(c), ...ev.flatMap((e) => e.facts)], "INV-NQ-11");
    expect(reply).toMatch(/NQ-05532/);
    expect(reply).toMatch(/included in the proposed \$2,400\.00 credit|billed correctly/);
  });

  it("a model reply saying the $2 is already in the proposed credit passes the guard", async () => {
    const c = await ctx();
    const plan = templatePlan({ seller: "Relaydesk", invoice_ref: "INV-NQ-11", question: QUESTION, history: [], known_tickets: [], first_turn: false, identity_verified: true });
    const ev = await executeEvidence(plan.evidence_requests, c);
    const facts = [...baseFacts(c), ...ev.flatMap((e) => e.facts)];
    const ticketFacts = ev.find((e) => e.request.kind === "ticket_example")!.facts.map((f) => f.text).join(" ");
    if (/included in the proposed/.test(ticketFacts)) {
      const reply = "No. The $2.00 billed for NQ-05532 is already included in the proposed $2,400.00 credit, so asking again does not add another credit. The credit is waiting for approval by the billing team.";
      expect(checkReply(reply, facts, [QUESTION]).problems).toEqual([]);
    } else {
      expect(ticketFacts).toMatch(/billed correctly/);
    }
  });
});

describe("payable guard does not treat 'charge' as an amount-owed claim", () => {
  it("accepts the held Dec 5 first answer", async () => {
    const c = await ctx();
    const ev = await executeEvidence([{ kind: "usage_summary" }], c);
    const facts = [...baseFacts(c), ...ev.flatMap((e) => e.facts)];
    const reply = "The $12,000.00 charge on your invoice is based on 6,000 ticket events billed at $2.00 each. However, 300 of those were extra events worth $600.00, and 900 tickets were closed by your employees, worth $1,800.00. According to §3, only tickets resolved by our agent are billable, so those 900 employee-closed tickets should not be charged. A $2,400.00 credit for these items is proposed and currently waiting for approval by our billing team. Until then, the invoice still shows the full $12,000.00.";
    expect(checkReply(reply, facts, ["Why did you charge us for tickets our staff closed?"]).problems).toEqual([]);
  });
});

describe("live journey Dec 5 (second run): first answer naming the 1,200 non-billable events", () => {
  it("passes the guard because the total is stated in the facts", async () => {
    const c = await ctx();
    const ev = await executeEvidence([{ kind: "usage_summary" }], c);
    const facts = [...baseFacts(c), ...ev.flatMap((e) => e.facts)];
    const reply = "Your invoice counted 6,000 events. 300 were extra events for tickets already counted (§2) and 900 tickets were closed by your employees (§3), so 1,200 events are not billable. A $2,400.00 credit is proposed and waiting for approval by the billing team; until then the invoice still shows $12,000.00 due.";
    expect(checkReply(reply, facts, ["Why did you charge us for tickets our staff closed?"]).problems).toEqual([]);
  });
});
