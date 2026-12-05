import {env} from "./env";
import { aiConfigured } from "./ai";
import { audit, q, tx } from "./db/pool";
import { PgStore } from "./db/pgStore";
import { caseEvents, getCase } from "./cases";
import { baseFacts, executeEvidence, type EvidenceContext } from "./assistant/evidence";
import { checkReply } from "./assistant/guard";
import { planTurn } from "./assistant/planner";
import { composeReply, moneyState, promptFingerprint, templateCompose, turnsFor } from "./assistant/turn";
import type { EvidenceRequest, Fact, Plan, TurnRecord } from "./assistant/types";
import type { CaseResult } from "./engine/types";

/**
 * "Compare this answer": freeze one buyer turn and answer it again with each configured model.
 * - answer mode: every model composes from the identical frozen evidence package;
 * - agent mode: every model plans its own read-only evidence requests against the frozen revision, then composes.
 * Arms run in parallel and never see each other's output. Nothing writes to Stripe, findings or the thread.
 * The stored result is what a refresh shows; nothing re-runs.
 */

export type CompareKind = "answer" | "agent" | "context";
export const compareModels = () => (process.env.COMPARE_MODELS || "gpt-4.1-mini,gpt-6-luna").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 3);
export const compareAllowance = () => Number(process.env.COMPARE_RUNS_PER_JUDGE || 3);

export interface Frozen {
  turn_id: number; buyer_message_id: number; question: string; history: { role: string; body: string }[]; known_tickets: string[];
  revision: number; money: EvidenceContext["money"]; event_ids: string[]; seller: string; invoice_ref: string;
  memory: { outcome: string; fact_id?: number } | null; prompt_fingerprint: string; frozen_at: string;
  original: { by: string; model: string | null; status: string; reply: string | null; requests: EvidenceRequest[] };
  facts: Fact[]; tool_menu: string[];
  /** "turn": facts as of the original answer (default). "now": the same question against today's balance. */
  as_of: "turn" | "now"; as_of_time: string; balance_state: BalanceState;
  /** Whether the re-read evidence matches what the original answer was given, fact for fact. */
  same_facts_as_original: boolean;
}
export type BalanceState = "credit_pending" | "credit_posted" | "paid" | "no_change";
export const balanceState = (m: EvidenceContext["money"]): BalanceState => m.paid ? "paid" : m.credit_posted_minor > 0 ? "credit_posted" : m.credit_pending ? "credit_pending" : "no_change";
export interface Arm {
  model_requested: string; planner_model: string | null; composer_model: string | null; by: "openai" | "template";
  state: "live" | "fallback" | "unavailable"; requests: EvidenceRequest[]; refused: string[]; facts: Fact[]; reply: string; cited: string[];
  guard: { passed: boolean; problems: string[] }; error?: string; ms: number;
}

const TOOL_MENU = ["usage_summary", "ticket_example", "contract_clause", "invoice_status", "account_scope"];
const TICKET = /\b[A-Z]{2,5}-\d{3,7}\b/g;

async function frozenRevision(caseId: string, revision: number) {
  const r = (await q<{ result: CaseResult }>("SELECT result FROM case_results WHERE case_id=$1 AND revision=$2", [caseId, revision]))[0];
  if (!r) throw new Error("The revision for that answer is missing");
  return r.result;
}

async function ctxFor(caseId: string, f: Frozen): Promise<EvidenceContext> {
  const result = await frozenRevision(caseId, f.revision);
  const events = (await caseEvents(caseId)).filter((e) => f.event_ids.includes(e.event_id));
  return { raw: await PgStore.forWorkspace((await getCase(caseId)).workspace_id), result, revision: f.revision, events, seller: f.seller, money: f.money };
}

export async function listComparisons(caseId: string) {
  return q<{ id: number; kind: CompareKind; buyer_message_id: number; frozen: Frozen; arms: Arm[] | null; status: string; created_at: string }>(
    "SELECT id,kind,buyer_message_id,frozen,arms,status,created_at FROM comparisons WHERE case_id=$1 ORDER BY id DESC", [caseId]);
}

export async function usedComparisons(judgeId: string) {
  return Number((await q<{ n: string }>("SELECT count(*) n FROM comparisons c JOIN workspaces w ON w.id=c.workspace_id WHERE w.judge_id=$1", [judgeId]))[0].n);
}

async function freeze(caseId: string, turn: TurnRecord & { created_at?: string; evidence?: unknown }, asOf: "turn" | "now" = "turn"): Promise<Frozen> {
  const c = (await getCase(caseId))!;
  const msgs = await q<{ id: number; role: string; body: string; visibility: string }>("SELECT id, role, body, visibility FROM messages WHERE case_id=$1 ORDER BY id", [caseId]);
  const me = msgs.find((m) => Number(m.id) === Number(turn.buyer_message_id));
  if (!me) throw new Error("Unknown buyer message");
  const history = msgs.filter((m) => Number(m.id) < Number(me.id) && m.visibility === "buyer" && m.role !== "system").map((m) => ({ role: m.role, body: m.body }));
  const prior = (await turnsFor(caseId)).filter((t) => Number(t.id) < Number(turn.id));
  const known = [...new Set(prior.flatMap((t) => [...(t.reply ?? "").matchAll(TICKET)].map((x) => x[0])))];
  const revision = Number(turn.revision);
  const result = await frozenRevision(caseId, revision);
  const asOfTime = asOf === "turn" && turn.created_at ? new Date(turn.created_at).toISOString() : new Date().toISOString();
  const money = await moneyState(caseId, result.invoice.stripe?.invoice_id, result, asOf === "turn" ? asOfTime : undefined);
  const events = (await caseEvents(caseId)).map((e) => e.event_id);
  const plan = (turn.plan ?? { evidence_requests: [] }) as Plan;
  const f: Frozen = {
    turn_id: Number(turn.id), buyer_message_id: Number(turn.buyer_message_id), question: me.body, history, known_tickets: known, revision, money, event_ids: events,
    seller: c.seller, invoice_ref: c.invoice_ref, memory: result.memory ? { outcome: result.memory.outcome, fact_id: result.memory.fact_id } : null,
    prompt_fingerprint: promptFingerprint(c.seller), frozen_at: new Date().toISOString(),
    original: { by: turn.by, model: turn.model, status: turn.status, reply: turn.reply, requests: plan.evidence_requests ?? [] },
    facts: [], tool_menu: TOOL_MENU,
    as_of: asOf, as_of_time: asOfTime, balance_state: balanceState(money), same_facts_as_original: false,
  };
  if (result.identity.status !== "verified") throw new Error("That answer was an identity hold; there is no evidence package to compare");
  const ctx = await ctxFor(caseId, f);
  const ev = await executeEvidence(f.original.requests, ctx);
  f.facts = [...baseFacts(ctx), ...ev.flatMap((e) => e.facts)];
  const originalTexts = ((turn.evidence ?? []) as { facts?: Fact[] }[]).flatMap((e) => e.facts ?? []).map((x) => x.text);
  const nowTexts = ev.flatMap((e) => e.facts).map((x) => x.text);
  f.same_facts_as_original = originalTexts.length > 0 && originalTexts.length === nowTexts.length && originalTexts.every((t, i) => t === nowTexts[i]);
  return f;
}

async function runArm(caseId: string, f: Frozen, kind: CompareKind, model: string): Promise<Arm> {
  const t0 = Date.now();
  const arm: Arm = { model_requested: model, planner_model: null, composer_model: null, by: "template", state: "unavailable", requests: f.original.requests, refused: [], facts: f.facts, reply: "", cited: [], guard: { passed: true, problems: [] }, ms: 0 };
  try {
    let plan: Plan = { by: "template", intent: "other", clarifying_question: null, evidence_requests: f.original.requests };
    if (kind === "agent") {
      plan = await planTurn({ seller: f.seller, invoice_ref: f.invoice_ref, question: f.question, history: f.history, known_tickets: f.known_tickets, first_turn: f.history.length === 0, identity_verified: true, model });
      arm.planner_model = plan.model ?? null;
      arm.requests = plan.evidence_requests;
      if (plan.error) arm.error = plan.error;
      const ev = await executeEvidence(plan.evidence_requests, await ctxFor(caseId, f));
      arm.refused = ev.filter((e) => !e.ok).map((e) => e.refused ?? "refused");
      arm.facts = [...baseFacts(await ctxFor(caseId, f)), ...ev.flatMap((e) => e.facts)];
    }
    if (kind === "agent" && plan.clarifying_question && !plan.evidence_requests.length) {
      arm.reply = plan.clarifying_question; arm.by = plan.by; arm.state = plan.by === "openai" ? "live" : "unavailable";
    } else if (!aiConfigured()) {
      arm.reply = templateCompose(plan, arm.facts, f.invoice_ref); arm.state = "unavailable"; arm.error = "OpenAI is not configured on this deployment";
    } else {
      const out = await composeReply(f.seller, f.question, f.history, arm.facts, model);
      arm.composer_model = out.model;
      const g = checkReply(out.reply, arm.facts, [f.question]);
      const unknown = out.cited_fact_ids.filter((x) => !arm.facts.some((fa) => fa.id === x));
      if (unknown.length) g.problems.push(`Cited unknown facts: ${unknown.join(", ")}`);
      arm.guard = { passed: g.passed && !unknown.length, problems: g.problems };
      if (arm.guard.passed) { arm.reply = out.reply; arm.by = "openai"; arm.state = "live"; arm.cited = out.cited_fact_ids; }
      else { arm.reply = templateCompose(plan, arm.facts, f.invoice_ref); arm.state = "fallback"; arm.error = "Model answer failed the reply guard; template answer from the same facts shown"; arm.cited = []; arm.composer_model = out.model; }
    }
  } catch (e) {
    arm.reply = templateCompose({ by: "template", intent: "other", clarifying_question: null, evidence_requests: [] }, arm.facts, f.invoice_ref);
    arm.state = "unavailable"; arm.error = `Model unavailable: ${(e as Error).message.slice(0, 160)}`;
  }
  arm.ms = Date.now() - t0;
  return arm;
}

/** Create (or return the stored) comparison for one buyer turn. Idempotent on client_key; bounded per judge. */
export async function compareTurn(opts: { caseId: string; workspaceId: string; judgeId: string; turnId: number; kind: CompareKind; clientKey: string; actor: string; asOf?: "turn" | "now" }) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(opts.clientKey)) throw new Error("Invalid request id");
  const requestKey=opts.workspaceId+":"+opts.kind+":"+opts.clientKey;
  const findStored=async()=>(await q<{id:number;arms:Arm[]|null}>("SELECT id,arms FROM comparisons WHERE case_id=$1 AND client_key=$2",[opts.caseId,requestKey]))[0];
  const existing=await findStored();
  if(existing)return {replay:true,id:Number(existing.id),arms:opts.kind==="context"?existing.arms:undefined};
  if (await usedComparisons(opts.judgeId) >= compareAllowance()) throw new Error(`You have used your ${compareAllowance()} live comparisons. The stored results and the recorded evaluation stay available.`);
  const turn = (await q<TurnRecord>("SELECT * FROM assistant_turns WHERE id=$1 AND case_id=$2", [opts.turnId, opts.caseId]))[0];
  if (!turn) throw new Error("Unknown answer");
  const f = await freeze(opts.caseId, turn, opts.asOf === "now" ? "now" : "turn");
  const row = await tx(async cl=>{
    // Serialize allocation of this judge's comparison budget across tabs and organizations.
    await cl.query("SELECT id FROM judges WHERE id=$1 FOR UPDATE",[opts.judgeId]);
    const replay=await cl.query("SELECT id FROM comparisons WHERE client_key=$1",[requestKey]);
    if(replay.rowCount)return null;
    const used=await cl.query("SELECT count(*) n FROM comparisons c JOIN workspaces w ON c.workspace_id=w.id WHERE w.judge_id=$1",[opts.judgeId]);
    if(Number(used.rows[0].n)>=compareAllowance())throw Error("This account has used its live comparison allowance.");
    return (await cl.query<{id:number}>("INSERT INTO comparisons(workspace_id,case_id,buyer_message_id,kind,client_key,frozen) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
      [opts.workspaceId, opts.caseId, f.buyer_message_id, opts.kind, requestKey, JSON.stringify(f)])).rows[0];
  });
  if (!row) return { replay: true, arms: opts.kind==="context"?(await findStored())?.arms:undefined };
  let arms:Arm[];
  if(opts.kind==="context"){
    const invoice=f.facts.find(fact=>fact.id==="B1");
    if(!invoice)throw Error("Missing invoice evidence.");
    const displayed:Fact={...invoice,id:"invoice_line"};
    const balance:Fact={id:"displayed_balance",source:invoice.source,text:"The displayed balance is $"+(f.money.balance_minor/100).toFixed(2)+"."};
    const base=[displayed,balance];
    // Neither arm receives old assistant replies. These can reveal evidence hidden from the invoice-only arm.
    const input={...f,history:[],original:{...f.original,requests:[]}};
    const model=env.openaiModel();
    arms=await Promise.all([base,[...base,...f.facts.filter(x=>x.id!=="B1")]].map(facts=>runArm(opts.caseId,{...input,facts},"answer",model)));
  } else arms = await Promise.all(compareModels().map((m) => runArm(opts.caseId, f, opts.kind, m)));
  await q("UPDATE comparisons SET arms=$2, status='done' WHERE id=$1", [row.id, JSON.stringify(arms)]);
  await audit(opts.caseId, opts.actor, "compare_answer", { comparison: row.id, kind: opts.kind, as_of: f.as_of, balance_state: f.balance_state, models: arms.map((a) => a.model_requested), states: arms.map((a) => a.state) });
  return { replay: false, id: Number(row.id), arms:opts.kind==="context"?arms:undefined };
}
