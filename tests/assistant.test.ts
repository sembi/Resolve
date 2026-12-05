import { describe, expect, it } from "vitest";
import { FileStore, ScopedStore, type RawStore } from "../lib/sources/store";
import { fixtureInvoice, runCase } from "../lib/engine/run";
import { classifyTickets, ticketVerdict } from "../lib/engine/relaydesk";
import { loadPlayable } from "../lib/events";
import { current, type ReviewedFact } from "../lib/engine/types";
import { executeEvidence, type EvidenceContext } from "../lib/assistant/evidence";
import { checkReply } from "../lib/assistant/guard";
import { templatePlan } from "../lib/assistant/planner";

const raw = new FileStore();
const NQ_Q = loadPlayable("fixtures/inputs/NQ.jsonl", 1);

async function nq(memory?: ReviewedFact[], r2: RawStore = raw) {
  return runCase({ raw: r2, invoice: await fixtureInvoice(raw, "INV-NQ-11"), events: [NQ_Q], memory });
}
const money = { credit_posted_minor: 0, credit_simulated: false, balance_minor: 1_200_000, paid: false, credit_pending: true };

describe("ticket classifier", () => {
  it("explains NQ-04801: billed twice, closed by an employee, $0 allowed", async () => {
    const r = await nq();
    const store = new ScopedStore(raw, "Relaydesk");
    store.grant(r.identity.scope!.value, "test");
    const c = await classifyTickets(store, r.invoice, r.identity.scope!.value, [NQ_Q]);
    const v = ticketVerdict(c, "NQ-04801", 200);
    expect(v.emissions).toBe(2);
    expect(v.final_actor).not.toBe("ai");
    expect(v.allowed_minor).toBe(0);
    expect(v.over_minor).toBe(400);
  });
});

describe("evidence reads", () => {
  it("splits the $2,400 into $600 extra events + $1,800 employee-closed tickets", async () => {
    const r = await nq();
    const ctx: EvidenceContext = { raw, result: r, revision: 1, events: [NQ_Q], seller: "Relaydesk", money };
    const [u, t] = await executeEvidence([{ kind: "usage_summary" }, { kind: "ticket_example", ticket_id: "NQ-04801" }], ctx);
    const text = u.facts.map((f) => f.text).join("\n");
    expect(text).toMatch(/300 of them .* \$600\.00/);
    expect(text).toMatch(/900 of those .* \$1,800\.00/);
    expect(text).toMatch(/4,800 × \$2\.00 = \$9,600\.00/);
    expect(text).toMatch(/\$2,400\.00 is proposed and waiting for approval/);
    expect(checkReply(t.facts.map(f=>f.text).join("\n"),[...u.facts,...t.facts]).passed).toBe(true);
    expect(t.facts.map((f) => f.text).join(" ")).toMatch(/included in the proposed \$2,400\.00 credit/);
  });
  it("refuses requests outside the menu and never reads other tenants", async () => {
    const r = await nq();
    const ctx: EvidenceContext = { raw, result: r, revision: 1, events: [NQ_Q], seller: "Relaydesk", money };
    const [bad] = await executeEvidence([{ kind: "contract_clause", clause: "DROP TABLE" }], ctx);
    expect(bad.ok).toBe(false);
    const [none] = await executeEvidence([{ kind: "ticket_example", ticket_id: "NQ-99999" }], ctx);
    expect(none.ok).toBe(false);
  });
});

describe("reply guard", () => {
  const facts = [{ id: "F1", text: "900 tickets closed by your employees, worth $1,800.00. Ticket NQ-04801 billed twice.", source: "x" }];
  it("accepts restated facts", () => expect(checkReply("900 tickets ($1,800) — e.g. NQ-04801.", facts).passed).toBe(true));
  it("rejects an invented amount", () => expect(checkReply("You are owed $2,700.", facts).passed).toBe(false));
  it("rejects an unknown ticket and internal IDs", () => {
    expect(checkReply("See NQ-12345.", facts).passed).toBe(false);
    expect(checkReply("Workspace wk_7f31 via ACT-801.", facts).passed).toBe(false);
  });
});

describe("deterministic planner", () => {
  const base = { seller: "Relaydesk", invoice_ref: "INV-NQ-11", history: [], known_tickets: [], first_turn: false, identity_verified: true };
  it("routes the three brief questions", () => {
    expect(templatePlan({ ...base, first_turn: true, question: "Why were we billed $12,000? Our staff closed many tickets." }).evidence_requests.map((r) => r.kind)).toEqual(["usage_summary", "contract_clause"]);
    const t = templatePlan({ ...base, question: "Can you show me one of those tickets?" }).evidence_requests[0];
    expect(t.kind).toBe("ticket_example");
    expect(templatePlan({ ...base, question: "How many times can one ticket count?" }).evidence_requests).toEqual([{ kind: "contract_clause", clause: "§2" }]);
  });
  it("resolves 'that one' to the ticket already discussed", () => {
    const p = templatePlan({ ...base, known_tickets: ["NQ-04801"], question: "Was that one credited?" });
    expect(p.evidence_requests[0]).toMatchObject({ kind: "ticket_example", ticket_id: "NQ-04801" });
  });
  it("asks one clarifying question when ambiguous", () => {
    expect(templatePlan({ ...base, question: "why?" }).clarifying_question).toBeTruthy();
  });
});

describe("cross-case memory", () => {
  async function factFrom(): Promise<ReviewedFact> {
    const r = await nq();
    const auth = r.identity.links.find((l) => l.key === r.identity.scope!.via)!;
    const agr = r.identity.links.find((l) => l.key.startsWith("agreement:"))!;
    const v = current(auth);
    return { id: 1, seller: "Relaydesk", debtor_id: r.invoice.erp_debtor_id, agreement_id: r.identity.agreement!.document_id, agreement_version: current(agr).sourceVersion,
      scope_field: "tenant_id", scope_value: r.identity.scope!.value, scope_label: r.identity.scope!.label, effective_from: v.effectiveFrom ?? null, effective_through: v.effectiveThrough ?? null,
      source_record: v.sourceRecord, source_version: v.sourceVersion, link_key: auth.key, origin_case: "case-A", reviewer: "analyst", status: "active" };
  }
  it("reuses a reviewed match only after revalidating it", async () => {
    const r = await nq([await factFrom()]);
    expect(r.memory?.outcome).toBe("reused");
    expect(r.memory?.message).toMatch(/confirmed in case-A\. Current agreement and activation checked\./);
    expect(r.decision.corrected_minor).toBe(960_000);
  });
  it("holds before usage is read when the match is revoked", async () => {
    const reads: string[] = [];
    const spy: RawStore = { kind: raw.kind, rows: (s, w) => { reads.push(s); return raw.rows(s, w); }, countByScope: (s) => raw.countByScope(s) };
    const r = await nq([{ ...(await factFrom()), status: "revoked", revoke_reason: "test" }], spy);
    expect(r.memory?.outcome).toBe("revoked");
    expect(r.decision.outcome).toBe("identity_hold");
    expect(reads.some((s) => s.startsWith("product."))).toBe(false);
  });
  it("invalidates the match when the agreement version changed, and re-derives", async () => {
    const r = await nq([{ ...(await factFrom()), agreement_version: "sha256:older" }]);
    expect(r.memory?.outcome).toBe("invalidated");
    expect(r.decision.corrected_minor).toBe(960_000);
  });
  it("says so when no match is on file", async () => {
    expect((await nq([])).memory?.outcome).toBe("none");
  });
});

describe("reply guard: status and premise checks (eval-kit cases)", () => {
  const facts = [
    { id: "F1", source: "s", text: "The balance currently due is $12,000.00." },
    { id: "F2", source: "s", text: "A $2,400.00 credit is pending approval. If issued, the balance becomes $9,600.00." },
    { id: "F3", source: "s", text: "The review found 300 duplicate events and 900 tickets closed by employees." },
  ];
  const ok = (r: string, ctx: string[] = []) => checkReply(r, facts, ctx).passed;
  it("accepts correct statements", () => {
    expect(ok("Your $2,400.00 credit is pending approval.")).toBe(true);
    expect(ok("The balance currently due is $12,000.00. If the credit is approved, it would be $9,600.00.")).toBe(true);
    expect(ok("You don't owe $7,000; the records show $12,000.00 due.", ["Do I owe $7,000?"])).toBe(true);
  });
  it("rejects a premature credit, a projected balance as due now and a swapped count", () => {
    expect(ok("We already issued the $2,400.00 credit.")).toBe(false);
    expect(ok("The balance currently due is $9,600.00.")).toBe(false);
    expect(ok("There were 900 duplicate events and 300 tickets closed by employees.")).toBe(false);
  });
  it("rejects a buyer-stated amount repeated as verified, and fact labels", () => {
    expect(ok("The invoice shows $7,000.00 due.", ["Does my invoice show $7,000.00?"])).toBe(false);
    expect(ok("The balance currently due is $12,000.00 (fact F1).")).toBe(false);
  });
});

describe("invoice status facts", () => {
  it("give the current balance and the conditional balance while the credit is pending", async () => {
    const r = await nq();
    const ctx: EvidenceContext = { raw, result: r, revision: 1, events: [NQ_Q], seller: "Relaydesk", money: { credit_posted_minor: 0, credit_simulated: false, balance_minor: 1200000, paid: false, credit_pending: true } };
    const [s] = await executeEvidence([{ kind: "invoice_status" }], ctx);
    const text = s.facts.map((f) => f.text).join(" ");
    expect(text).toMatch(/still shows \$12,000\.00 due/);
    expect(text).toMatch(/If the \$2,400\.00 credit is approved and posted, the balance would be \$9,600\.00/);
  });
  it("re-read the posted state after approval", async () => {
    const r = await nq();
    const ctx: EvidenceContext = { raw, result: r, revision: 1, events: [NQ_Q], seller: "Relaydesk", money: { credit_posted_minor: 240000, credit_simulated: true, balance_minor: 960000, paid: false, credit_pending: false } };
    const [s] = await executeEvidence([{ kind: "invoice_status" }], ctx);
    expect(s.facts.map((f) => f.text).join(" ")).toMatch(/\$2,400\.00 has been posted \(simulated\); the balance due is now \$9,600\.00/);
  });
});
