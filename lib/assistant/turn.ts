import { z } from "zod";
import { aiConfigured, openai } from "../ai";
import { env } from "../env";
import { audit, q, tx } from "../db/pool";
import { PgStore } from "../db/pgStore";
import {missingEvidence} from "../collections/connections";
import {usd} from "../engine/text";
import { invoiceFor, approvalsFor, caseEvents, deliverEvent, getCase, latestResult, messagesFor, paymentsFor } from "../cases";
import { baseFacts, executeEvidence, type EvidenceContext } from "./evidence";
import { checkReply } from "./guard";
import { planTurn, PLANNER_SYSTEM } from "./planner";
import { createHash } from "node:crypto";
import type { EvidenceResult, Fact, Plan, TurnRecord, TurnStatus } from "./types";

export const ASSISTANT_LABEL = (seller: string) => `${seller} Billing Assistant · powered by Resolve`;
const TICKET = /\b[A-Z]{2,5}-\d{3,7}\b/g;

const ComposeSchema = z.object({ reply: z.string(), cited_fact_ids: z.array(z.string()) });
const composeJson = { type: "object", additionalProperties: false, required: ["reply", "cited_fact_ids"], properties: { reply: { type: "string" }, cited_fact_ids: { type: "array", items: { type: "string" } } } };

function composeSystem(seller: string) {
  return `You are the ${seller} billing assistant replying to a buyer in a chat about their invoice. Write a short, plain-English answer (2-6 sentences, or a short list when giving counts).
Use ONLY the facts provided; restate numbers and amounts exactly as written. When explaining a charge, give every count and its dollar amount from the facts (billed events, extra events, tickets closed by the buyer's employees, billable tickets) and the credit status, as a short list. Quote a clause only if it is in the facts. List the fact IDs you used in cited_fact_ids only; never write fact IDs or labels in the reply text.
When the buyer asks what they owe, what to pay or how much a usage charge should be, use the reconciliation fact: say what the bill shows, then the count and unit price the records support and that amount, then whether the change is awaiting review or already applied. For an issued invoice also state the amount currently due, and give a balance that depends on a pending step only together with its condition. Never present the billed count or the displayed amount as what the buyer should pay when the reconciliation supports a different amount.
When the buyer asserts something the records cannot confirm (for example who closed a ticket), attribute it to them ("You've told us …") rather than stating it as fact. If the buyer mentions an amount that does not match the facts, say plainly that it does not match the records; never repeat it as true.
If a credit is only proposed, say it is waiting for approval by the billing team; never promise it. Never mention internal systems, workspace IDs, source code, other customers or employees' names. Do not invent anything.`;
}

/** Fingerprint of the planner and composer instructions, frozen with each comparison. */
export function promptFingerprint(seller: string) {
  return "sha256:" + createHash("sha256").update(PLANNER_SYSTEM).update("\n---\n").update(composeSystem(seller)).digest("hex").slice(0, 16);
}

/** Deterministic composer: restates the facts in order. Used when the model is unavailable or fails checks. */
export function templateCompose(plan: Plan, facts: Fact[], inv: string): string {
  if (plan.clarifying_question) return plan.clarifying_question;
  const body = facts.filter((f) => !f.id.startsWith("B")).map((f) => f.text);
  if (!body.length) return `I could not find verified records to answer that about ${inv}. A billing specialist will review it.`;
  return body.join("\n");
}

export async function composeReply(seller: string, question: string, history: { role: string; body: string }[], facts: Fact[], model = env.openaiModel()) {
  const res = await openai().chat.completions.create({
    model,
    messages: [
      { role: "system", content: composeSystem(seller) },
      { role: "user", content: JSON.stringify({ thread: history.slice(-6), question, facts: facts.map((f) => ({ id: f.id, text: f.text })) }) },
    ],
    response_format: { type: "json_schema", json_schema: { name: "buyer_answer", strict: true, schema: composeJson } },
  });
  const d = ComposeSchema.parse(JSON.parse(res.choices[0]?.message?.content ?? "null"));
  return { ...d, model: res.model ?? model };
}

/**
 * Credit and payment state for a case. With `asOf`, only approvals and payments recorded by that time count, so a
 * replay of an earlier answer sees the balance the buyer saw then (e.g. $12,000 with a pending $2,400 credit).
 */
export async function moneyState(caseId: string, invoiceId: string | undefined, r: { invoice: { amount_remaining_minor: number }; decision: { outcome: string } }, asOf?: string) {
  const t = asOf ? Date.parse(asOf) : Infinity;
  const approvals = (await approvalsFor(caseId)).filter((a) => Date.parse(a.approved_at) <= t);
  const applied = approvals.filter((a) => a.status === "applied" || a.status === "simulated_applied");
  const credit = applied.reduce((a, x) => a + Number(x.amount_minor), 0);
  const lastDetail = applied.at(-1)?.detail as { amount_remaining?: number } | null | undefined;
  const balance = lastDetail?.amount_remaining ?? r.invoice.amount_remaining_minor - (applied.some((a) => a.status === "simulated_applied") ? credit : 0);
  const paid = invoiceId ? (await paymentsFor(invoiceId)).some((p) => p.status === "succeeded" && p.verified && Date.parse(p.created_at) <= t) : false;
  return {
    credit_posted_minor: credit, credit_simulated: applied.some((a) => a.status === "simulated_applied"), balance_minor: paid ? 0 : balance, paid,
    credit_pending: !applied.length && (r.decision.outcome === "propose_credit_note" || r.decision.outcome === "propose_draft_reduction"),
  };
}

/** Plan → validated scoped reads → compose → check. Exactly one turn per buyer message. */
export async function runTurn(caseId: string, buyerMessageId: number): Promise<TurnRecord> {
  const claimed = await q<{ id: number }>("INSERT INTO assistant_turns(case_id,buyer_message_id,by,status,question) SELECT $1,$2,'template','working',body FROM messages WHERE id=$2 AND case_id=$1 ON CONFLICT (buyer_message_id) DO NOTHING RETURNING id", [caseId, buyerMessageId]);
  if (!claimed.length) return (await turnFor(buyerMessageId))!;
  const turnId = claimed[0].id;
  const c = (await getCase(caseId))!;
  const msgs = await messagesFor(caseId);
  const me = msgs.find((m) => m.id === buyerMessageId)!;
  const history = msgs.filter((m) => m.id < buyerMessageId && m.visibility === "buyer" && m.role !== "system").map((m) => ({ role: m.role, body: m.body }));
  const priorTurns = await turnsFor(caseId);
  const known = [...new Set(priorTurns.flatMap((t) => [...(t.reply ?? "").matchAll(TICKET)].map((x) => x[0])))];
  const latest = await latestResult(caseId);
  const r = latest!.result;

  let plan: Plan;
  let evidence: EvidenceResult[] = [];
  let reply: string;
  let status: TurnStatus;
  let by: "openai" | "template" = "template";
  let model: string | null = null;
  const notes: string[] = [];
  let cited: string[] = [];
  let checks = { passed: true, problems: [] as string[] };

  if (r.identity.status !== "verified") {
    // Missing authorization: hold BEFORE any usage read. No plan is executed.
    plan = { by: "template", intent: "other", clarifying_question: null, evidence_requests: [] };
    status = "held_identity";
    reply = `Thanks for your question about ${r.invoice.invoice_ref}. Before I look at usage, we need to confirm which account records your agreement covers. A billing specialist has been notified and will reply here. Nothing will be charged or changed on this basis in the meantime.`;
    notes.push(`Identity hold: ${r.identity.hold_reason ?? "relationship not verified"}. No account-scoped reads.`);
  } else {
    plan = await planTurn({ seller: c.seller, invoice_ref: r.invoice.invoice_ref, question: me.body, history, known_tickets: known, first_turn: priorTurns.length === 0, identity_verified: true });
    if (plan.error) notes.push(plan.error);
    model = plan.model ?? null;
    if (plan.clarifying_question && !plan.evidence_requests.length) {
      status = "clarifying";
      reply = plan.clarifying_question;
      by = plan.by;
    } else {
      const ctx: EvidenceContext = { raw: await PgStore.forWorkspace(c.workspace_id), result: r, revision: latest!.revision, events: await caseEvents(caseId), seller: c.seller, money: await moneyState(caseId, r.invoice.stripe?.invoice_id, r) };
      evidence = await executeEvidence(plan.evidence_requests, ctx);
      const facts = [...baseFacts(ctx), ...evidence.flatMap((e) => e.facts)];
      const factOnly = evidence.flatMap((e) => e.facts);
      const missingTicket=evidence.some(e=>e.request.kind==="ticket_example" && e.request.ticket_id && !e.ok);
      if (missingTicket) {
        status="needs_review";reply="I could not verify that ticket on this invoice. Can you check the ticket reference?";
      } else if (!factOnly.length) {
        status = "needs_review";
        reply = templateCompose(plan, [], r.invoice.invoice_ref);
        notes.push("No verified facts were returned for the plan");
      } else if (plan.by === "openai" && aiConfigured()) {
        try {
          const out = await composeReply(c.seller, me.body, history, facts);
          model = out.model;
          cited = out.cited_fact_ids;
          const unknown = cited.filter((id) => !facts.some((f) => f.id === id));
          checks = checkReply(out.reply, facts, [me.body]);
          if (unknown.length) checks = { passed: false, problems: [...checks.problems, `Cited unknown facts: ${unknown.join(", ")}`] };
          if (checks.passed) { reply = out.reply; by = "openai"; status = "answered"; }
          else {
            // Hold the model's draft for the analyst; the buyer gets the deterministic answer built from the same facts.
            notes.push(`Model draft held for review: ${checks.problems.join("; ")}`);
            await q("INSERT INTO messages(case_id,role,body,turn_id,visibility,meta) VALUES($1,'assistant',$2,$3,'internal',$4)", [caseId, out.reply, turnId, JSON.stringify({ held_draft: true, problems: checks.problems })]);
            reply = templateCompose(plan, facts, r.invoice.invoice_ref);
            status = "fallback";
          }
        } catch (e) {
          notes.push(`Model compose failed: ${(e as Error).message.slice(0, 160)}`);
          reply = templateCompose(plan, facts, r.invoice.invoice_ref);
          status = "fallback";
        }
      } else {
        reply = templateCompose(plan, facts, r.invoice.invoice_ref);
        status = "fallback";
      }
      if (status !== "answered") {
        const c2 = checkReply(reply, facts, [me.body]);
        if (!c2.passed) { status = "needs_review"; notes.push(...c2.problems); reply = `Thanks — a billing specialist will review this and reply here.`; }
      }
    }
  }

  await q("UPDATE assistant_turns SET model=$2, by=$3, status=$4, plan=$5, evidence=$6, reply=$7, checks=$8, revision=$9 WHERE id=$1",
    [turnId, model, by, status, JSON.stringify(plan), JSON.stringify(evidence), reply, JSON.stringify({ ...checks, cited, notes }), latest!.revision]);
  await q("INSERT INTO messages(case_id,role,body,turn_id,visibility,meta) VALUES($1,'assistant',$2,$3,'buyer',$4)",
    [caseId, reply, turnId, JSON.stringify({ by, status, model, activity: evidence.filter((e) => e.ok).map((e) => e.activity), display: evidence.map((e) => e.display).filter(Boolean), clauses: evidence.filter((e) => e.ok && e.request.kind === "contract_clause").flatMap((e) => e.facts.map((f) => f.text)) })]);
  if (status === "needs_review" || status === "held_identity") await q("UPDATE cases SET updated_at=now() WHERE id=$1", [caseId]);
  await audit(caseId, "assistant", "assistant_turn", { turn: turnId, status, by, requests: plan.evidence_requests.length });
  return (await turnFor(buyerMessageId))!;
}

export async function turnFor(buyerMessageId: number) {
  return (await q<TurnRecord>("SELECT * FROM assistant_turns WHERE buyer_message_id=$1", [buyerMessageId]))[0];
}
export async function turnsFor(caseId: string) {
  return q<TurnRecord>("SELECT * FROM assistant_turns WHERE case_id=$1 ORDER BY id", [caseId]);
}

/**
 * A buyer message. The first question opens the investigation (recompute); follow-ups never recompute, so the
 * approval target stays stable and a question can never create a credit. Repeating a client_msg_id adds nothing.
 */
export async function postBuyerMessage(caseId: string, clientMsgId: string, body: string, actor = "buyer", source = "buyer_portal") {
  const text = body.trim().slice(0, 2000);
  if (!text) throw new Error("Empty message");
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(clientMsgId)) throw new Error("Invalid message id");
  const dup = (await q<{ id: number }>("SELECT id FROM messages WHERE case_id=$1 AND client_msg_id=$2", [caseId, clientMsgId]))[0];
  if (dup) {
    const t = (await turnFor(dup.id)) ?? (await runTurn(caseId, dup.id));
    await audit(caseId, actor, "assistant_replay", { turn: t.id, client_msg_id: clientMsgId });
    return { duplicate: true, turn: t };
  }
  const c = await getCase(caseId);
  if (c.workspace_id) {
    const [ws]=await q<{vendor:string;connections:Record<string,string>}>("SELECT vendor,connections FROM workspaces WHERE id=$1",[c.workspace_id]);
    if(!ws.connections.stripe)throw Error("Connect a billing source before opening this invoice.");
    if(missingEvidence(ws.vendor,ws.connections).length) {
      // Answer from the invoice without opening a billable investigation or reading any operational source.
      const {inv}=await invoiceFor(c,await PgStore.forWorkspace(c.workspace_id));
      const shown=inv.stripe?.number ?? inv.invoice_ref;
      const reply=(inv.kind==="reviewable_usage_draft"?"The draft":"Invoice "+shown)+" lists "+inv.quantity.toLocaleString()+" units at "+usd(inv.unit_amount_minor)+" each. The displayed line total is "+usd(inv.line_amount_minor)+". The billing team needs supporting records to verify which work qualified.";
      const plan={by:"template",intent:"invoice_status",evidence_requests:[],clarifying_question:null};
      const evidence=[{request:{kind:"invoice_status"},ok:true,activity:"Read the invoice only",facts:[{id:"I1",text:reply,source:inv.stripe?"stripe.invoice:"+inv.stripe.invoice_id:"stripe.baseline:"+inv.invoice_ref}]}];
      return tx(async cl=>{
        await cl.query("SELECT id FROM cases WHERE id=$1 FOR UPDATE",[caseId]);
        const prior=await cl.query<TurnRecord>("SELECT t.* FROM assistant_turns t JOIN messages m ON m.id=t.buyer_message_id WHERE m.case_id=$1 AND m.client_msg_id=$2",[caseId,clientMsgId]);
        if(prior.rows[0])return {duplicate:true,turn:prior.rows[0]};
        const msg=await cl.query("INSERT INTO messages(case_id,role,body,client_msg_id) VALUES($1,'buyer',$2,$3) RETURNING id",[caseId,text,clientMsgId]);
        const answer=await cl.query<TurnRecord>("INSERT INTO assistant_turns(case_id,buyer_message_id,by,status,question,plan,evidence,reply,checks) VALUES($1,$2,'template','needs_review',$3,$4,$5,$6,$7) RETURNING *",[caseId,msg.rows[0].id,text,JSON.stringify(plan),JSON.stringify(evidence),reply,JSON.stringify({passed:true,problems:[],cited:["I1"],notes:["Invoice-only response. No usage read."]})]);
        const turn=answer.rows[0];
        await cl.query("INSERT INTO messages(case_id,role,body,turn_id,visibility,meta) VALUES($1,'assistant',$2,$3,'buyer',$4)",[caseId,reply,turn.id,JSON.stringify({by:"template",status:"needs_review",activity:["Read the invoice only"]})]);
        return {duplicate:false,turn};
      });
    }
  }
  const latest = await latestResult(caseId);
  if (!latest?.result.question) {
    await deliverEvent(caseId, { event_id: `msg-${clientMsgId}`, at: new Date().toISOString(), source, type: "customer_message", payload: { body: text, client_msg_id: clientMsgId } }, actor);
  } else {
    await q("INSERT INTO messages(case_id,role,body,client_msg_id) VALUES($1,'buyer',$2,$3) ON CONFLICT DO NOTHING", [caseId, text, clientMsgId]);
  }
  const m = (await q<{ id: number }>("SELECT id FROM messages WHERE case_id=$1 AND client_msg_id=$2", [caseId, clientMsgId]))[0];
  if (!m) throw new Error("Message was not recorded");
  return { duplicate: false, turn: await runTurn(caseId, m.id) };
}


/** Answer buyer messages that arrived as delivered events (presenter tools) and have no turn yet. */
export async function answerPendingMessages(caseId: string) {
  const pending = await q<{ id: number }>("SELECT m.id FROM messages m LEFT JOIN assistant_turns t ON t.buyer_message_id=m.id WHERE m.case_id=$1 AND m.role='buyer' AND t.id IS NULL ORDER BY m.id", [caseId]);
  const out = [];
  for (const m of pending) out.push(await runTurn(caseId, m.id));
  return out;
}
