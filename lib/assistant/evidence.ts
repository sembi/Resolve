import { ScopedStore, recordVersion, type RawStore } from "../sources/store";
import { classifyTickets, ticketVerdict } from "../engine/relaydesk";
import { usd } from "../engine/text";
import type { CaseEvent, CaseResult } from "../engine/types";
import type { EvidenceRequest, EvidenceResult, Fact } from "./types";

export interface EvidenceContext {
  raw: RawStore;
  result: CaseResult;
  revision: number;
  events: CaseEvent[];
  seller: string;
  /** Current financial state of this thread (from approvals and payments, not from the model). */
  money: { credit_posted_minor: number; credit_simulated: boolean; balance_minor: number; paid: boolean; credit_pending: boolean };
}

const TICKET_RE = /^[A-Z]{2,5}-\d{3,7}$/;

/** Validate a planned request against a fixed menu. Anything else is refused, never executed. */
export function validateRequest(r: EvidenceRequest, ctx: EvidenceContext): string | undefined {
  switch (r.kind) {
    case "usage_summary":
    case "invoice_status":
    case "account_scope":
      return;
    case "contract_clause":
      return /^§\d{1,2}$/.test(r.clause) ? undefined : `Clause "${r.clause}" is not a clause label`;
    case "ticket_example":
      if (r.ticket_id && !TICKET_RE.test(r.ticket_id)) return `"${r.ticket_id}" is not a ticket reference`;
      if (ctx.seller !== "Relaydesk" && r.ticket_id) return "Per-item lookups by ID are only available for ticket billing";
      return;
    default:
      return "Unknown evidence request";
  }
}

/** The facts every reply may use: the buyer's own bill. */
export function baseFacts(ctx: EvidenceContext): Fact[] {
  const inv = ctx.result.invoice;
  const period = new Date(inv.period_start).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const src = inv.stripe ? `stripe.invoice:${inv.stripe.invoice_id}` : `stripe.baseline:${inv.invoice_ref} (simulated)`;
  const billedNoun = ctx.seller === "Relaydesk" ? "recorded ticket events" : "billing scans";
  const out: Fact[] = [
    inv.kind === "reviewable_usage_draft"
      ? { id: "B1", text: `The upcoming draft bill ${inv.invoice_ref} for ${period} (not issued yet) shows ${inv.quantity.toLocaleString()} ${billedNoun} at ${usd(inv.unit_amount_minor)} = ${usd(inv.line_amount_minor)}.`, source: src }
      : { id: "B1", text: `Invoice ${inv.invoice_ref} covers ${period}: ${inv.quantity.toLocaleString()} ${billedNoun} at ${usd(inv.unit_amount_minor)} = ${usd(inv.line_amount_minor)}.`, source: src },
  ];
  const rc = reconFact(ctx);
  if (rc) out.push(rc);
  const rf = reviewedFact(ctx.result);
  if (rf) out.push({ ...rf, id: "B2" });
  return out;
}

const supportedNoun = (seller: string) => seller === "Relaydesk" ? "billable resolutions" : "signed deliveries";

/**
 * The AR reconciliation for amount questions, computed in code: the amount the bill shows, the amount the records and
 * the agreement support, and whether the change is awaiting review or already applied. Present on every answer, so an
 * amount-owed reply never has to rely on the planner having asked for it; the guard checks replies against it.
 */
export function reconFact(ctx: EvidenceContext): Fact | undefined {
  const r = ctx.result, d = r.decision, m = ctx.money;
  if (r.identity.status !== "verified" || d.billable_units == null || d.corrected_minor == null || !d.adjustment_minor) return;
  const draft = r.invoice.kind === "reviewable_usage_draft";
  const shown = d.original_minor - r.invoice.prior_credit_minor;
  const sup = d.corrected_minor;
  const cover = `${draft ? "Your agreement covers" : "The records support"} ${d.billable_units.toLocaleString()} ${supportedNoun(ctx.seller)} at ${usd(d.unit_amount_minor)} each, or ${usd(sup)}`;
  const delta = usd(Math.abs(d.adjustment_minor));
  const src = `AR reconciliation, case revision ${ctx.revision}`;
  if (m.credit_posted_minor > 0) {
    const text = draft
      ? `The draft has been corrected to ${usd(sup)} (simulated; not issued yet). It showed ${usd(shown)} before the correction. ${cover}.`
      : `The original invoice was ${usd(shown)}. ${cover}. The ${usd(m.credit_posted_minor)} credit has been posted${m.credit_simulated ? " (simulated)" : ""}.`;
    return { id: "B3", text, source: src, recon: { displayed_minor: shown, supported_minor: sup, state: "applied", draft } };
  }
  const text = draft
    ? `The draft shows ${usd(shown)}. ${cover}. The proposed ${delta} reduction is awaiting review.`
    : `The invoice shows ${usd(shown)}. ${cover}. The proposed ${delta} credit is awaiting review.`;
  return { id: "B3", text, source: src, recon: { displayed_minor: shown, supported_minor: sup, state: "pending", draft } };
}

/** When this revision's customer match reused a reviewed finding (re-checked against current sources), the model may cite it. */
function reviewedFact(r: CaseResult): Fact | undefined {
  const m = r.memory;
  if (m?.outcome !== "reused" || !m.fact_id || r.identity.status !== "verified") return;
  return { id: "R1", text: `This account match was confirmed by a billing reviewer in an earlier case and re-checked today against the current signed agreement${r.identity.agreement ? ` ${r.identity.agreement.document_id}` : ""}.`, source: `reviewed_fact:${m.fact_id}` };
}

function clauseMap(r: CaseResult) {
  const m = new Map<string, { doc: string; text: string }>();
  for (const c of r.usage?.rule.clauses ?? []) m.set(c.clause, { doc: c.doc_id, text: c.quote });
  for (const t of r.extraction?.terms ?? []) if (!m.has(t.citation.clause)) m.set(t.citation.clause, { doc: t.citation.doc_id, text: t.citation.quote });
  return m;
}

function funnelValue(r: CaseResult, re: RegExp) {
  return r.usage?.funnel.find((f) => re.test(f.label))?.value;
}

function moneyFacts(ctx: EvidenceContext, prefix: string): Fact[] {
  const d = ctx.result.decision;
  const m = ctx.money;
  const sim = ctx.result.invoice.origin !== "stripe_live" ? " (simulated)" : "";
  const out: Fact[] = [];
  if (m.credit_posted_minor > 0 && d.outcome === "propose_draft_reduction") out.push({ id: `${prefix}1`, text: `The draft has been corrected to ${usd(d.corrected_minor ?? 0)} (simulated): the billing team approved the ${usd(m.credit_posted_minor)} reduction. It showed ${usd(d.original_minor)} before and has not been issued yet.`, source: "approvals (simulated)" });
  else if (m.credit_posted_minor > 0) out.push({ id: `${prefix}1`, text: `A credit of ${usd(m.credit_posted_minor)} has been posted${m.credit_simulated ? " (simulated)" : ""}; the balance due is now ${usd(m.balance_minor)}.`, source: "approvals + invoice after-state" });
  else if (m.credit_pending && d.adjustment_minor && d.outcome === "propose_draft_reduction") out.push({ id: `${prefix}1`, text: `The draft shows ${usd(d.original_minor)}. A reduction of ${usd(Math.abs(d.adjustment_minor))} is proposed and awaiting review by the billing team${sim}; the bill has not been issued yet. If approved, the draft will be ${usd(d.corrected_minor ?? 0)}.`, source: `case revision ${ctx.revision}` });
  else if (m.credit_pending && d.adjustment_minor) {
    const due = ctx.result.invoice.amount_remaining_minor;
    const after = d.remaining_after_minor ?? due - Math.abs(d.adjustment_minor);
    out.push({ id: `${prefix}1`, text: `A credit of ${usd(Math.abs(d.adjustment_minor))} is proposed and waiting for approval by the billing team${sim}. Until then the invoice still shows ${usd(due)} due.`, source: `case revision ${ctx.revision}` });
    out.push({ id: `${prefix}3`, text: `If the ${usd(Math.abs(d.adjustment_minor))} credit is approved and posted, the balance would be ${usd(after)}.`, source: `computed from invoice ${ctx.result.invoice.invoice_ref} and case revision ${ctx.revision}` });
  }
  else if (d.outcome === "explain_no_change") out.push({ id: `${prefix}1`, text: `No further credit applies: the current charge of ${usd(d.original_minor - ctx.result.invoice.prior_credit_minor)} is supported.`, source: `case revision ${ctx.revision}` });
  if (m.paid) out.push({ id: `${prefix}2`, text: "The invoice has been paid.", source: "payments (verified)" });
  return out;
}

async function scopedStore(ctx: EvidenceContext) {
  const id = ctx.result.identity;
  if (id.status !== "verified" || !id.scope) throw new Error("Account match is not verified");
  const store = new ScopedStore(ctx.raw, ctx.seller);
  store.grant(id.scope.value, id.path[id.path.length - 1] ?? "verified");
  return store;
}

/** Execute validated requests through the scoped store; return cited facts. */
export async function executeEvidence(reqs: EvidenceRequest[], ctx: EvidenceContext): Promise<EvidenceResult[]> {
  const out: EvidenceResult[] = [];
  const r = ctx.result;
  const price = r.invoice.unit_amount_minor;
  let n = 0;
  const fid = () => `F${++n}`;
  for (const req of reqs.slice(0, 4)) {
    const refused = validateRequest(req, ctx);
    if (refused) { out.push({ request: req, ok: false, activity: "Refused a request outside the allowed reads", refused, facts: [] }); continue; }
    try {
      if (req.kind === "usage_summary") {
        if (!r.usage) throw new Error("No verified usage on this revision");
        const facts: Fact[] = [];
        const src = ctx.seller === "Relaydesk" ? `product.billing_outbox [verified workspace, ${r.invoice.invoice_ref} period]` : `dispatch.billing_scans [verified site, ${r.invoice.invoice_ref} period]`;
        if (ctx.seller === "Relaydesk") {
          const total = funnelValue(r, /^Outbox emissions/) ?? 0;
          const extra = Math.abs(funnelValue(r, /^Extra emissions/) ?? 0);
          const distinct = funnelValue(r, /^Distinct tickets/) ?? 0;
          const human = Math.abs(funnelValue(r, /employee/) ?? 0);
          const eligible = r.usage.billable_units;
          facts.push(
            { id: fid(), text: `${total.toLocaleString()} billable events were recorded for the period, billed at ${usd(price)} each (${usd(total * price)}).`, source: src },
            { id: fid(), text: `${extra.toLocaleString()} of them were extra events for tickets that had already been counted, worth ${usd(extra * price)}. §2 counts each ticket once per billing period.`, source: `${src}; agreement §2` },
            { id: fid(), text: `That leaves ${distinct.toLocaleString()} distinct tickets.`, source: src },
            { id: fid(), text: `${human.toLocaleString()} of those tickets were handed to one of your employees, who closed them, worth ${usd(human * price)}. §3 bills only tickets the agent resolved itself.`, source: "product.lifecycle [verified workspace]; agreement §3" },
            { id: fid(), text: `${eligible.toLocaleString()} tickets were resolved by the agent and are billable: ${eligible.toLocaleString()} × ${usd(price)} = ${usd(eligible * price)}.`, source: src },
            { id: fid(), text: `Together the extra events (${usd(extra * price)}) and the employee-closed tickets (${usd(human * price)}) come to ${usd((extra + human) * price)}: ${(extra + human).toLocaleString()} events that are not billable.`, source: "computed from the counts above" },
          );
        } else {
          for (const f of r.usage.funnel) facts.push({ id: fid(), text: `${f.label.replace(/Billing scans at D-\d+/, "Billing scans at your contracted site")}: ${Math.abs(f.value).toLocaleString()}.`, source: src });
          facts.push({ id: fid(), text: `${r.usage.billable_units.toLocaleString()} × ${usd(price)} = ${usd(r.usage.billable_units * price)}.`, source: "computed from the counts above" });
        }
        facts.push(...moneyFacts(ctx, "M"));
        out.push({ request: req, ok: true, activity: `Recounted ${r.invoice.invoice_ref} usage`, facts });
      } else if (req.kind === "contract_clause") {
        const c = clauseMap(r).get(req.clause);
        if (!c) throw new Error(`Clause ${req.clause} is not among the cited agreement clauses`);
        out.push({ request: req, ok: true, activity: `Checked agreement ${c.doc} ${req.clause}`, facts: [{ id: fid(), text: `${c.doc} ${req.clause} says: "${c.text}"`, source: `contracts.document:${c.doc}#${req.clause}` }] });
      } else if (req.kind === "account_scope") {
        const id = r.identity;
        if (id.status !== "verified" || !id.agreement) throw new Error("Account match is not verified");
        const noun = ctx.seller === "Relaydesk" ? "tickets" : "deliveries";
        const place = ctx.seller === "Relaydesk" ? "workspace" : "site";
        const others = id.candidates.filter((c) => c.verdict === "excluded").length;
        const facts: Fact[] = [{ id: fid(), text: `This bill counts only ${noun} from the ${place} covered by your signed agreement ${id.agreement.document_id} for ${r.invoice.customer_label}.`, source: `contracts.document:${id.agreement.document_id}; ${id.scope?.via ?? ""}` }];
        const rf = reviewedFact(r);
        if (rf) facts.push({ ...rf, id: fid() });
        if (others) facts.push({ id: fid(), text: `${others === 1 ? "Another similarly named " + place + " is" : `${others} similarly named ${place}s are`} covered by a separately signed agreement, so ${others === 1 ? "its" : "their"} ${noun} were not counted on this bill.`, source: "contracts.document (other agreement); provisioning records" });
        out.push({ request: req, ok: true, activity: `Checked which ${place} agreement ${id.agreement.document_id} covers`, facts });
      } else if (req.kind === "invoice_status") {
        const facts: Fact[] = [...moneyFacts(ctx, "S")];
        if (!facts.length) facts.push({ id: fid(), text: `${usd(r.invoice.amount_remaining_minor)} is currently due on ${r.invoice.invoice_ref}.`, source: r.invoice.stripe ? `stripe.invoice:${r.invoice.stripe.invoice_id}` : "simulated bill" });
        out.push({ request: req, ok: true, activity: `Checked ${r.invoice.invoice_ref} balance`, facts });
      } else if (req.kind === "ticket_example") {
        if (ctx.seller !== "Relaydesk") {
          const ex = r.usage?.examples[0];
          if (!ex) throw new Error("No example on this revision");
          out.push({ request: req, ok: true, activity: `Retrieved ${ex.title}`, facts: [{ id: fid(), text: `${ex.title}${ex.caption ? `: ${ex.caption}` : ""}`, source: "dispatch records [verified site]" }], display: { title: ex.title, rows: ex.rows } });
          continue;
        }
        const store = await scopedStore(ctx);
        const cls = await classifyTickets(store, r.invoice, r.identity.scope!.value, ctx.events);
        let ticket = req.ticket_id ?? undefined;
        if (!ticket) {
          const sel = req.selector ?? "employee_closed_billed_twice";
          ticket = sel === "autonomous" ? cls.eligible[0] : sel === "employee_closed" ? cls.humanClosed[0] : (cls.humanClosed.find((t) => cls.byTicket.get(t)!.length > 1) ?? cls.humanClosed[0]);
        }
        if (!ticket || !cls.byTicket.has(ticket)) throw new Error(`${req.ticket_id ?? "That ticket"} was not billed on ${r.invoice.invoice_ref}`);
        const v = ticketVerdict(cls, ticket, price);
        const actor = v.final_actor === "ai" ? "the agent resolved it itself" : v.final_actor ? "it was handed to one of your employees, who closed it" : "no resolution was recorded";
        const includedInCredit = v.over_minor > 0 && (ctx.money.credit_pending || ctx.money.credit_posted_minor > 0);
        const rows = cls.byTicket.get(ticket)!;
        const facts: Fact[] = [
          { id: fid(), text: `Ticket ${ticket} was billed ${v.emissions === 1 ? "once" : v.emissions === 2 ? "twice" : `${v.emissions} times`}: ${v.emissions} events at ${usd(price)} = ${usd(v.billed_minor)}.`, source: rows.map((e) => `product.billing_outbox:${String(e.emission_id)}@${recordVersion(e)}`).join(", ") },
          { id: fid(), text: `Final resolution of ${ticket}: ${actor}.`, source: `product.lifecycle [${ticket}]` },
          { id: fid(), text: `Allowed under §2 and §3 for ${ticket}: ${v.allowed_units} ${v.allowed_units === 1 ? "unit" : "units"}, ${usd(v.allowed_minor)}.`, source: "agreement §2, §3" },
        ];
        if (v.over_minor > 0) facts.push({ id: fid(), text: includedInCredit ? `The ${usd(v.over_minor)} excess for ${ticket} is included in the ${ctx.money.credit_posted_minor ? "posted" : "proposed"} ${usd(ctx.money.credit_posted_minor || Math.abs(r.decision.adjustment_minor ?? 0))} credit.` : `${usd(v.over_minor)} was billed above what the agreement allows for ${ticket}.`, source: `case revision ${ctx.revision}` });
        else facts.push({ id: fid(), text: `${ticket} is billed correctly; nothing is owed back for it.`, source: `case revision ${ctx.revision}` });
        out.push({
          request: req, ok: true, activity: `Retrieved ticket ${ticket}`, facts,
          display: { title: `Ticket ${ticket}`, rows: [...v.lifecycle.map((l) => ({ record: "Ticket activity", when: l.occurred_at, what: l.action, by: l.actor_kind === "ai" ? "Agent" : "Your employee" })), ...rows.map((e) => ({ record: "Billing event", when: String(e.occurred_at), what: "billed", by: usd(price) }))] },
        });
      }
    } catch (e) {
      out.push({ request: req, ok: false, activity: "Could not complete a read", refused: (e as Error).message, facts: [] });
    }
  }
  return out;
}
