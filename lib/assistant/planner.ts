import { z } from "zod";
import { aiConfigured, openai } from "../ai";
import { env } from "../env";
import type { EvidenceRequest, Intent, Plan } from "./types";

export interface PlanInput {
  /** Model override (comparison arms); defaults to OPENAI_MODEL. */
  model?: string;
  seller: string;
  invoice_ref: string;
  question: string;
  /** Buyer-visible thread so far (oldest first), excluding the current question. */
  history: { role: string; body: string }[];
  /** Ticket IDs the assistant already discussed in this thread (resolves "that one"). */
  known_tickets: string[];
  first_turn: boolean;
  identity_verified: boolean;
}

const TICKET = /\b([A-Z]{2,5}-\d{3,7})\b/;

/** Questions about how much to pay, owe or be charged. */
const AMOUNT_Q = /\b(how much|owe|owed|pay|paying|payable|amount|total|cost|charged?|bill(?:ed)? for|balance|due)\b/i;

/**
 * Deterministic plan augmentation: an amount question always reads the verified usage count and the current bill
 * state (both come from usage_summary), whatever the planner chose, so the answer can state the supported amount and not only the displayed one.
 */
export function ensureAmountEvidence(question: string, reqs: EvidenceRequest[]): EvidenceRequest[] {
  if (!AMOUNT_Q.test(question)) return reqs;
  const out = [...reqs];
  // usage_summary carries the verified count, its dollar amount and the current bill state (pending/applied/paid).
  if (!out.some((r) => r.kind === "usage_summary")) out.unshift({ kind: "usage_summary" });
  return out.slice(0, 4);
}

/** "Do I get another credit / $2 if I ask again?" — a repeat-credit follow-up about a ticket already discussed. */
const REPEAT_CREDIT = /\b(again|another|on top|twice|second|extra|more|double)\b[^.?!]*(\bcredit|\brefund|\$\d|\bmoney back)|(\bcredit|\brefund|\$\d)[^.?!]*\b(again|on top|twice|second time|another)\b/i;

/**
 * Follow-ups about a ticket already discussed read that ticket's own verdict (which says whether its excess is
 * already inside the proposed or posted credit) and the current credit status, whatever the planner chose.
 */
export function ensureFollowUpEvidence(question: string, known: string[], reqs: EvidenceRequest[]): EvidenceRequest[] {
  if (!REPEAT_CREDIT.test(question)) return reqs;
  const named = question.match(TICKET)?.[1];
  const ticket = named ?? known.at(-1);
  const out = [...reqs];
  if (ticket && !out.some((r) => r.kind === "ticket_example" && r.ticket_id === ticket)) out.unshift({ kind: "ticket_example", ticket_id: ticket, selector: null });
  if (!out.some((r) => r.kind === "invoice_status" || r.kind === "usage_summary")) out.splice(1, 0, { kind: "invoice_status" });
  return out.slice(0, 4);
}

/** Deterministic planner used when the model is unavailable. Same menu, same validation. */
export function templatePlan(p: PlanInput, error?: string): Plan {
  const q = p.question.toLowerCase();
  const reqs: EvidenceRequest[] = [];
  let intent: Intent = "explain_charge";
  const id = p.question.toUpperCase().match(TICKET)?.[1];
  const words = q.split(/\s+/).filter(Boolean).length;
  if (id || /\b(that|this|the same) (one|ticket)\b|\bone of (those|these|them|the tickets)\b|\bshow me (a|one|an)\b|\ba ticket\b|\bexample\b|\bwhich ticket/.test(q)) {
    intent = "ticket_detail";
    reqs.push({ kind: "ticket_example", ticket_id: id ?? p.known_tickets.at(-1) ?? null, selector: id || p.known_tickets.length ? null : "employee_closed_billed_twice" });
  } else if (/how many times|count(ed)? (once|twice|more)|twice|same ticket|one ticket/.test(q)) {
    intent = "counting_rule";
    reqs.push({ kind: "contract_clause", clause: "§2" });
  } else if (/\b(pay|paid|balance|due|owe|status)\b/.test(q) && !p.first_turn) {
    intent = "invoice_status";
    reqs.push({ kind: "invoice_status" });
  } else if (/irish|ireland|other (team|entity|workspace|company)|sister/.test(q)) {
    intent = "scope_question";
    reqs.push({ kind: "account_scope" });
  } else if ((words <= 2 && !p.first_turn) || !/bill|invoice|charg|clos|resolv|employee|ticket|deliver|receipt|scan|credit|contract|agreement|amount|duplicate|handoff|unit|balance|owed|owe|paid|payment|linen|reconcil|usage/.test(q)) {
    return { by: "template", intent: "other", clarifying_question: `Do you want me to go through the ${p.invoice_ref} charge again, or look at one specific ticket?`, evidence_requests: [], error };
  } else {
    reqs.push({ kind: "usage_summary" }, { kind: "contract_clause", clause: "§3" });
  }
  return { by: "template", intent, clarifying_question: null, evidence_requests: ensureFollowUpEvidence(p.question, p.known_tickets, ensureAmountEvidence(p.question, reqs)), error };
}

const PlanSchema = z.object({
  intent: z.enum(["explain_charge", "ticket_detail", "counting_rule", "invoice_status", "scope_question", "other"]),
  clarifying_question: z.string().nullable(),
  evidence_requests: z.array(z.object({
    kind: z.enum(["usage_summary", "ticket_example", "contract_clause", "invoice_status", "account_scope"]),
    ticket_id: z.string().nullable(),
    selector: z.enum(["employee_closed_billed_twice", "employee_closed", "autonomous"]).nullable(),
    clause: z.string().nullable(),
  })).max(4),
});
const planJson = {
  type: "object", additionalProperties: false, required: ["intent", "clarifying_question", "evidence_requests"],
  properties: {
    intent: { type: "string", enum: ["explain_charge", "ticket_detail", "counting_rule", "invoice_status", "scope_question", "other"] },
    clarifying_question: { type: ["string", "null"], description: "Only when the question cannot be answered without one more detail; otherwise null" },
    evidence_requests: {
      type: "array", maxItems: 4,
      items: {
        type: "object", additionalProperties: false, required: ["kind", "ticket_id", "selector", "clause"],
        properties: {
          kind: { type: "string", enum: ["usage_summary", "ticket_example", "contract_clause", "invoice_status", "account_scope"] },
          ticket_id: { type: ["string", "null"] },
          selector: { type: ["string", "null"], enum: ["employee_closed_billed_twice", "employee_closed", "autonomous", null] },
          clause: { type: ["string", "null"], description: "e.g. §2" },
        },
      },
    },
  },
};

export const PLANNER_SYSTEM = `You plan evidence reads for a billing assistant answering a buyer about one invoice. You never answer the question yourself.
Pick at most 4 requests from this menu:
- usage_summary: recount billed units for this invoice (counts, extra events, tickets closed by the buyer's employees, billable units, proposed or posted credit).
- ticket_example: one ticket's billing events and final resolution. Use ticket_id when the buyer names or refers to a ticket already discussed (use the known ticket list for "that one", "it", "this ticket"). Otherwise use a selector.
- contract_clause: the signed clause text (clause label like "§2" counting, "§3" eligibility, "§1" price).
- invoice_status: current balance, credit and payment state.
- account_scope: which of the buyer's workspaces or sites this bill covers, and whether another entity's or team's usage was included. Use it for questions about other teams, entities, countries or accounts.
Rules: For a first question disputing the bill, request usage_summary and the eligibility clause. For "how many times can one ticket count" request only contract_clause §2. Prefer reading evidence over asking. Only if no menu item could help and the thread gives no way to resolve the question, return no requests and one short clarifying_question. Never request anything outside the menu.`;

export async function planTurn(p: PlanInput): Promise<Plan> {
  if (!aiConfigured()) return templatePlan(p, "OPENAI_API_KEY not set");
  const model = p.model ?? env.openaiModel();
  try {
    const res = await openai().chat.completions.create({
      model,
      messages: [
        { role: "system", content: PLANNER_SYSTEM },
        { role: "user", content: JSON.stringify({ seller: p.seller, invoice: p.invoice_ref, first_turn: p.first_turn, known_tickets: p.known_tickets, thread: p.history.slice(-8), question: p.question }) },
      ],
      response_format: { type: "json_schema", json_schema: { name: "evidence_plan", strict: true, schema: planJson } },
    });
    const d = PlanSchema.parse(JSON.parse(res.choices[0]?.message?.content ?? "null"));
    const reqs: EvidenceRequest[] = d.evidence_requests.map((r): EvidenceRequest => {
      switch (r.kind) {
        case "ticket_example": return { kind: "ticket_example", ticket_id: r.ticket_id?.toUpperCase() ?? null, selector: r.selector };
        case "contract_clause": return { kind: "contract_clause", clause: (r.clause ?? "").replace(/^(section|clause)\s*/i, "§").replace(/^(\d)/, "§$1") };
        default: return { kind: r.kind };
      }
    });
    // An explicit ticket reference takes precedence over a sample or an earlier ticket.
    const ticket=p.seller==="Relaydesk"?p.question.toUpperCase().match(TICKET)?.[1]:undefined;
    if(ticket && !reqs.some(r=>r.kind==="ticket_example" && r.ticket_id===ticket)){
      for(let i=reqs.length-1;i>=0;i--)if(reqs[i].kind==="ticket_example")reqs.splice(i,1);
      reqs.unshift({kind:"ticket_example",ticket_id:ticket,selector:null});
    }
    const plan = { by: "openai" as const, model: res.model ?? model, intent: d.intent, clarifying_question: d.clarifying_question || null, evidence_requests: ensureFollowUpEvidence(p.question, p.known_tickets, ensureAmountEvidence(p.question, reqs)) };
    // A clarifying question is kept only when nothing was planned; an amount question always gets its reads.
    if (plan.evidence_requests.length && !reqs.length) plan.clarifying_question = null;
    return plan;
  } catch (e) {
    return templatePlan(p, `Model planning failed: ${(e as Error).message.slice(0, 160)}`);
  }
}
