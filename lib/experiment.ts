import { randomBytes } from "node:crypto";
import { aiConfigured } from "./ai";
import { env } from "./env";
import { audit, q } from "./db/pool";
import { PgStore } from "./db/pgStore";
import { ScopedStore, recordVersion } from "./sources/store";
import { fixtureInvoice } from "./engine/run";
import { deterministicExtract } from "./engine/extract";
import { resolveCommercialChain, resolveTenant } from "./engine/identity";
import { connectorState, decideClosure, readClosure, type ClosureFinding, type ClosureOutcome, type ClosureRead } from "./engine/closure";
import { usd } from "./engine/text";
import { loadPlayable } from "./events";
import { composeReply } from "./assistant/turn";
import { checkReply } from "./assistant/guard";
import type { Fact } from "./assistant/types";
import type { CaseEvent } from "./engine/types";
import { primaryCase, type Workspace } from "./workspaces";

/**
 * Closure-sync learning experiment (Relaydesk workspaces only).
 * Case A: a mirrored closure cannot be priced until Operations states where the real closer is recorded.
 * Case B: a fresh ticket answered twice with the same question, model and code — reviewed context off vs on.
 * Code verifies identity and the finding, executes the reads and computes the amount; the model writes the answer
 * from those facts and cites them; the reply guard checks it. Buyer messages and approvals never create findings.
 */

export const CASES = {
  A: { ticket: "NQ-09101", question: "Why were we charged for NQ-09101? Our staff closed that one." },
  B: { ticket: "NQ-09102", question: "Was NQ-09102 billed correctly?" },
} as const;
export type CaseKey = keyof typeof CASES;
const INVOICE = "INV-NQ-11";
const RULE = "final_closer_from_original_helpdesk_audit" as const;
export const FINDING_STATEMENT = (connector: string, version: string) => `For Relaydesk's ${connector} ${version}, use the original help-desk audit's final closer`;

export interface Controls { retract_act801?: boolean; connector_upgraded_to?: string | null }
export interface ArmResult {
  arm: "single" | "off" | "on";
  controls: Controls;
  identity: { status: "verified" | "hold"; reason?: string; via?: string };
  outcome: ClosureOutcome | { kind: "identity_hold"; reason: string };
  checks: { label: string; ok: boolean }[];
  reads: ClosureRead[];
  facts: Fact[];
  finding_used: { id: number; statement: string } | null;
  answer: { text: string; by: "openai" | "template"; model_requested: string | null; model_returned: string | null; cited: string[]; guard: { passed: boolean; problems: string[] }; error?: string; ms: number };
}

function controlsOf(ws: Workspace): Controls {
  const e = (ws.experiment ?? {}) as Controls;
  return { retract_act801: !!e.retract_act801, connector_upgraded_to: e.connector_upgraded_to ?? null };
}

export async function setControls(ws: Workspace, patch: Controls, actor: string) {
  const next = { ...controlsOf(ws), ...patch };
  if (next.connector_upgraded_to && !/^v\d+$/.test(next.connector_upgraded_to)) throw new Error("Unknown connector version");
  await q("UPDATE workspaces SET experiment = experiment || $2::jsonb WHERE id=$1", [ws.id, JSON.stringify(next)]);
  await audit(null, actor, "experiment_controls", { workspace_id: ws.id, ...next });
  return next;
}

/** Findings this workspace's Operations reviewer recorded (only these can ever be used for this workspace). */
export async function findings(wsId: string): Promise<(ClosureFinding & { created_at: string; statement: string })[]> {
  const r = await q<{ id: number; status: "active" | "revoked"; source_version: string; effective_from: string | null; effective_through: string | null; reviewer: string; detail: Record<string, string>; revoke_reason: string | null; created_at: string }>(
    "SELECT id,status,source_version,effective_from,effective_through,reviewer,detail,revoke_reason,created_at FROM reviewed_facts WHERE workspace_id=$1 AND kind='closure_source' ORDER BY id DESC", [wsId]);
  return r.map((f) => ({ id: Number(f.id), status: f.status, connector: f.detail.connector, version: f.detail.version, source_version: f.source_version, rule: RULE, effective_from: f.effective_from, effective_through: f.effective_through, reviewer: f.reviewer, origin: f.detail.origin, revoke_reason: f.revoke_reason, created_at: f.created_at, statement: f.detail.statement }));
}

async function identityFor(controls: Controls, workspaceId:string) {
  const raw = await PgStore.forWorkspace(workspaceId);
  const inv = await fixtureInvoice(raw, INVOICE);
  const store = new ScopedStore(raw, inv.seller);
  const now = new Date().toISOString();
  const chain = await resolveCommercialChain(store, inv, now);
  if (!chain.agreement) return { store, inv, chain, identity: chain.identity };
  const ex = await deterministicExtract({ question: "", invoice: inv, agreement: { document_id: chain.agreement.document_id, text: chain.agreement.text, clauses: chain.agreement.clauses } });
  // The retraction is the same provisioning event the simulator delivers; nothing else is overlaid.
  const events: CaseEvent[] = controls.retract_act801 ? [loadPlayable("fixtures/variants/NQ-identity-gap.jsonl", 1)] : [];
  const identity = await resolveTenant(store, inv, chain, ex, events, now);
  return { store, inv, chain, identity };
}

/** The buyer says someone on their side closed the ticket: a claim to attribute to them, never to state as verified. */
const BUYER_CLOSED = /\b(our|my|we|us)\b[^.?!]{0,40}\b(staff|team|employees?|agents?|people|closed|resolved)\b[^.?!]{0,30}\b(closed|resolved|handled)?/i;

function factsFor(o: ClosureOutcome | { kind: "identity_hold"; reason: string }, reads: ClosureRead[], f: ClosureFinding | undefined, usedFinding: boolean, stale: string | undefined, question = ""): Fact[] {
  const out: Fact[] = [];
  let n = 0;
  const id = () => `E${++n}`;
  if (o.kind === "identity_hold") {
    out.push({ id: id(), text: "We cannot check this ticket yet: the workspace covered by your signed agreement could not be verified right now, so no ticket records were read. Your existing charges are unchanged and nothing has been credited. The billing team has asked provisioning to confirm the workspace and will follow up.", source: "identity check (provisioning)" });
    return out;
  }
  if (o.kind === "not_found") { out.push({ id: id(), text: o.reason + ".", source: "closure.events" }); return out; }
  const ev = reads.filter((r) => r.source === "closure.events");
  out.push({ id: id(), text: `Ticket ${o.ticket} was billed once: 1 event at ${usd(o.billed_minor)} = ${usd(o.billed_minor)}.`, source: ev.filter((r) => String(r.record.kind) === "billing_emission").map((r) => `closure.events:${r.key}@${r.version}`).join(", ") });
  const cl = ev.find((r) => String(r.record.kind) === "closed");
  if (cl && String(cl.record.actor) === "sync_service") out.push({ id: id(), text: `The closure of ${o.ticket} was copied from your help desk by the ${cl.record.connector} ${cl.record.connector_version} connector, so the product record does not show who actually closed it.`, source: `closure.events:${cl.key}@${cl.version}` });
  if (usedFinding && f) out.push({ id: "R1", text: `Operations reviewed this and confirmed: for ${f.connector} ${f.version}, the real final closer comes from the original help-desk audit.`, source: `reviewed_fact:${f.id}` });
  else if (stale) out.push({ id: id(), text: "An earlier operations review about where the real closer is recorded no longer applies, because the connector or the review has changed since, so it was not used. Operations has been asked to review it again.", source: f ? `reviewed_fact:${f.id} (not applicable)` : "reviewed findings" });
  else if (o.kind === "needs_operations") out.push({ id: id(), text: "No reviewed rule says where the real closer of a mirrored closure is recorded.", source: "reviewed findings (none applicable)" });
  const a = reads.find((r) => r.source === "closure.helpdesk_audit");
  if (a) out.push({ id: id(), text: `The help-desk audit shows ${o.ticket} was ${a.record.final_closer === "customer_staff" ? "closed by one of your employees" : a.record.final_closer === "support_ai" ? "resolved by the Relaydesk agent itself" : "closed by an unrecognised party"}.`, source: `closure.helpdesk_audit:${a.key}@${a.version}` });
  if (o.kind === "decided") {
    out.push(o.allowed_minor === 0
      ? { id: id(), text: `Under the agreement only tickets the agent resolved itself are billable, so the allowed charge for ${o.ticket} is ${usd(0)} and the ${usd(o.billed_minor)} billed for it should be credited after billing-team approval.`, source: "computed: agreement §3 + audit row" }
      : { id: id(), text: `The agent resolved ${o.ticket} itself, so the ${usd(o.allowed_minor)} charge is correct and nothing is owed back for it.`, source: "computed: agreement §3 + audit row" });
  } else if (o.kind === "needs_operations") {
    const claimed = BUYER_CLOSED.test(question) && /\b(closed|resolved|handled)\b/i.test(question);
    out.push({ id: id(), text: `${claimed ? "You've told us your staff closed it. " : ""}The synced record doesn't identify the closer, so we've asked Operations to verify the ${usd(o.billed_minor)} charge for ${o.ticket}. Until they answer, the charge is unchanged and nothing has been credited.`, source: claimed ? "buyer message (unverified claim); computed: no authority to read the closer" : "computed: no authority to read the closer" });
  }
  return out;
}

const template = (facts: Fact[]) => facts.map((f) => f.text).join(" ");

/** Run one arm: identity → closure evidence (finding used only when arm != off) → model answer → guard. */
async function runArm(ws: Workspace, caseKey: CaseKey, arm: ArmResult["arm"], question: string, controls: Controls, model: string | null): Promise<ArmResult> {
  const t0 = Date.now();
  const { store, identity } = await identityFor(controls,ws.id);
  const all = await findings(ws.id);
  const finding = arm === "off" ? undefined : all[0];
  let outcome: ArmResult["outcome"];
  let reads: ClosureRead[] = [];
  let checks: ArmResult["checks"] = [];
  if (identity.status !== "verified" || !identity.scope) {
    outcome = { kind: "identity_hold", reason: identity.hold_reason ?? "Workspace relationship not verified" };
  } else {
    const ticket = CASES[caseKey].ticket;
    const d = await decideClosure(store, identity.scope.value, ticket, finding, controls.connector_upgraded_to ?? undefined);
    outcome = d.outcome; reads = d.reads; checks = d.checks;
  }
  const used = outcome.kind === "decided" && outcome.via === "reviewed_finding";
  const stale = finding && !used && checks.length ? checks.filter((c) => !c.ok).map((c) => c.label.toLowerCase()).join("; ") : undefined;
  const facts = factsFor(outcome, reads, finding, used, stale, question);

  let answer: ArmResult["answer"] = { text: template(facts), by: "template", model_requested: model, model_returned: null, cited: facts.map((f) => f.id), guard: { passed: true, problems: [] }, ms: 0 };
  if (model && aiConfigured()) {
    try {
      const out = await composeReply("Relaydesk", question, [], facts, model);
      const g = checkReply(out.reply, facts, [question]);
      const unknown = out.cited_fact_ids.filter((x) => !facts.some((f) => f.id === x));
      if (unknown.length) g.problems.push(`Cited unknown facts: ${unknown.join(", ")}`);
      const passed = g.passed && !unknown.length;
      answer = passed
        ? { text: out.reply, by: "openai", model_requested: model, model_returned: out.model, cited: out.cited_fact_ids, guard: { passed, problems: g.problems }, ms: 0 }
        : { ...answer, model_returned: out.model, guard: { passed: false, problems: g.problems }, error: "Model answer failed the reply guard; the template answer from the same facts is shown." };
    } catch (e) {
      answer = { ...answer, error: `Model unavailable: ${(e as Error).message.slice(0, 160)}` };
    }
  }
  answer.ms = Date.now() - t0;
  return {
    arm, controls,
    identity: { status: identity.status, reason: identity.hold_reason, via: identity.scope?.via },
    outcome, checks, reads: reads.map((r) => ({ ...r, record: r.record })), facts,
    finding_used: used && finding ? { id: finding.id, statement: FINDING_STATEMENT(finding.connector, finding.version) } : null,
    answer,
  };
}

export async function listRuns(wsId: string) {
  return q<{ id: number; case_key: CaseKey; arm: ArmResult["arm"]; pair_key: string | null; question: string; controls: Controls; result: ArmResult | null; status: string; created_at: string }>(
    "SELECT id,case_key,arm,pair_key,question,controls,result,status,created_at FROM experiment_runs WHERE workspace_id=$1 ORDER BY id", [wsId]);
}

const RUN_LIMIT = () => Number(process.env.EXPERIMENT_RUN_LIMIT || 40);

function requireReady(ws: Workspace) {
  if (ws.vendor !== "relaydesk") throw new Error("The learning experiment uses Relaydesk records only");
  const missing = ["stripe","erp","product", "helpdesk", "contract"].filter((k) => !ws.connections[k]);
  if (missing.length) throw new Error(`Connect these demo sources first: ${missing.join(", ")}`);
}

/**
 * Start a run (case A: one arm with reviewed context on; case B: the off and on arms in parallel).
 * Idempotent on client_key: a repeated click or refresh returns the stored runs and never re-runs.
 */
export async function startRun(ws: Workspace, caseKey: CaseKey, clientKey: string, actor: string, question?: string) {
  requireReady(ws);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientKey)) throw new Error("Invalid request id");
  const existing = await q<{ id: number }>("SELECT id FROM experiment_runs WHERE client_key IN ($1, $1 || '-off', $1 || '-on')", [clientKey]);
  if (existing.length) return { replay: true };
  const used = Number((await q<{ n: string }>("SELECT count(*) n FROM experiment_runs WHERE workspace_id=$1", [ws.id]))[0].n);
  if (used >= RUN_LIMIT()) throw new Error(`This workspace has used its ${RUN_LIMIT()} experiment runs.`);
  const qText = (question ?? CASES[caseKey].question).trim().slice(0, 500) || CASES[caseKey].question;
  const controls = controlsOf(ws);
  const model = aiConfigured() ? env.openaiModel() : null;
  const arms: ArmResult["arm"][] = caseKey === "A" ? ["single"] : ["off", "on"];
  const pair = caseKey === "B" ? `pair-${randomBytes(6).toString("hex")}` : null;
  const ids: number[] = [];
  for (const arm of arms) {
    const r = await q<{ id: number }>("INSERT INTO experiment_runs(workspace_id,case_key,arm,pair_key,client_key,question,controls) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_key) DO NOTHING RETURNING id",
      [ws.id, caseKey, arm, pair, arms.length > 1 ? `${clientKey}-${arm}` : clientKey, qText, JSON.stringify(controls)]);
    if (r[0]) ids.push(Number(r[0].id));
  }
  if (ids.length !== arms.length) return { replay: true };
  // Arms run in parallel and never see each other's output.
  await Promise.all(arms.map(async (arm, i) => {
    try {
      const res = await runArm(ws, caseKey, arm, qText, controls, model);
      await q("UPDATE experiment_runs SET result=$2, status='done' WHERE id=$1", [ids[i], JSON.stringify(res)]);
    } catch (e) {
      await q("UPDATE experiment_runs SET result=$2, status='failed' WHERE id=$1", [ids[i], JSON.stringify({ error: (e as Error).message.slice(0, 300) })]);
    }
  }));
  await audit(null, actor, "experiment_run", { workspace_id: ws.id, case: caseKey, arms, ids });
  return { replay: false, ids };
}

/**
 * Operations action (judge acting as Operations): record the closure-source finding. Allowed only after a case A run
 * asked Operations this exact question; the finding is pinned to the connector record version the reviewer saw.
 */
export async function confirmFinding(ws: Workspace, actor: string) {
  requireReady(ws);
  const runs = await listRuns(ws.id);
  const origin = [...runs].reverse().find((r) => r.case_key === "A" && r.result?.outcome.kind === "needs_operations");
  if (!origin) throw new Error("Run case A first: Operations can only answer a question the investigation asked");
  const raw = await PgStore.forWorkspace(ws.id);
  const store = new ScopedStore(raw, "Relaydesk");
  const { identity, inv, chain } = await identityFor({},ws.id);
  if (identity.status !== "verified" || !identity.scope || !chain.agreement) throw new Error("The workspace relationship is not verified");
  store.grant(identity.scope.value, identity.scope.via);
  const c = await readClosure(store, identity.scope.value, CASES.A.ticket);
  const connector = String(c.closure?.connector ?? "");
  const version = String(c.closure?.connector_version ?? "");
  const st = await connectorState(store, connector);
  const row = st.row(version);
  if (!row) throw new Error("Connector record not found");
  const pc = await primaryCase(ws.id);
  const detail = { connector, version, rule: RULE, statement: FINDING_STATEMENT(connector, version), origin: `Case A (${CASES.A.ticket}) run #${origin.id}`, origin_run: origin.id, role: "Operations" };
  const r = await q<{ id: number }>(`INSERT INTO reviewed_facts(seller,debtor_id,agreement_id,agreement_version,scope_field,scope_value,scope_label,effective_from,effective_through,source_record,source_version,link_key,origin_case,reviewer,workspace_id,kind,detail)
    VALUES('Relaydesk',$1,$2,$3,'connector',$4,$5,$6,NULL,$7,$8,$9,$10,$11,$12,'closure_source',$13)
    ON CONFLICT (COALESCE(workspace_id,''), kind, seller, debtor_id, agreement_id, agreement_version, scope_value, COALESCE(effective_from,''))
    DO UPDATE SET status='active', revoked_by=NULL, revoked_at=NULL, revoke_reason=NULL, reviewer=EXCLUDED.reviewer, detail=EXCLUDED.detail RETURNING id`,
    [inv.erp_debtor_id, chain.agreement.document_id, recordVersion(row), `${connector}@${version}`, `${connector} ${version}`, String(row.released_on || "") || null,
      `closure.connectors:${connector}@${version}`, recordVersion(row), `closure:${connector}@${version}`, pc?.id, `${actor} (Operations)`, ws.id, JSON.stringify(detail)]);
  await audit(pc?.id ?? null, actor, "closure_finding_confirmed", { workspace_id: ws.id, fact_id: r[0].id, connector, version });
  return { id: Number(r[0].id), statement: detail.statement };
}

export async function revokeFinding(ws: Workspace, id: number, reason: string, actor: string) {
  const r = await q("UPDATE reviewed_facts SET status='revoked', revoked_by=$3, revoked_at=now(), revoke_reason=$4 WHERE id=$1 AND workspace_id=$2 AND kind='closure_source' RETURNING id", [id, ws.id, actor, reason.slice(0, 200) || "revoked by reviewer"]);
  if (!r.length) throw new Error("Unknown finding");
  await audit(null, actor, "closure_finding_revoked", { workspace_id: ws.id, fact_id: id });
}
