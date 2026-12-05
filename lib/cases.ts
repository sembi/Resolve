import {missingEvidence} from "./collections/connections";
import { reportUsage } from "./collections/meter";
import { recordInvestigation } from "./collections/billing";
import { randomBytes } from "node:crypto";
import { audit, q, tx } from "./db/pool";
import { PgStore } from "./db/pgStore";
import { fixtureInvoice, runCase } from "./engine/run";
import type { CaseEvent, CaseResult, InvoiceSnapshot } from "./engine/types";
import { current } from "./engine/types";
import { openaiExtract, type Draft } from "./ai";
import { stripeKeyKind } from "./env";
import { boundInvoice, issuedCreditNotes, liveInvoiceSnapshot, verifyInvoicePayment, recordPayment, threadsForInvoice, type Binding } from "./stripe/live";
import { requireVerifiedAccount, stripe } from "./stripe/client";
import { memoryFor } from "./memory";
import { usd } from "./engine/text";

export interface CaseRow {
  id: string; invoice_ref: string; seller: string; mode: "live" | "simulation"; label: string; status: string; revision: number;
  workspace_id: string | null; kind: "thread" | "whatif"; thread_role: string | null; archived_at: string | null; memory_mode: string | null; stripe_binding: Binding | null;
  parent_case_id: string | null; buyer_seen_at: string | null; buyer_seen_state: string | null; closed_at: string | null; created_at: string; updated_at: string;
}

/** ID of the first seeded Relaydesk live thread. Later fresh invoice runs create new primary threads. */
export const LIVE_CASE = "case-relaydesk-live";
export const GP_CASE = "case-tideway-gp";

/** Create the two showcase cases and their buyer links (explicit setup action; idempotent). */
export async function seedCases() {
  const defs = [
    { id: LIVE_CASE, ref: "INV-NQ-11", seller: "Relaydesk", mode: "live", label: "Relaydesk · North Quay UK Billing · INV-NQ-11 (live sandbox invoice)" },
    { id: GP_CASE, ref: "LIN-884", seller: "Tideway Linen", mode: "simulation", label: "Tideway Linen · Harborlight AP · LIN-884 (simulated upcoming bill)" },
  ];
  for (const d of defs) {
    await q("INSERT INTO cases(id,invoice_ref,seller,mode,label,status,kind,thread_role) VALUES($1,$2,$3,$4,$5,'awaiting_question','thread','primary') ON CONFLICT (id) DO NOTHING", [d.id, d.ref, d.seller, d.mode, d.label]);
    const has = await q("SELECT 1 FROM buyer_links WHERE case_id=$1", [d.id]);
    if (!has.length) await q("INSERT INTO buyer_links(token,case_id) VALUES($1,$2)", [randomBytes(18).toString("base64url"), d.id]);
  }
  return listCases();
}

/** A judge workspace's own copy of a vendor's showcase thread (generated IDs; never the operator's fixed IDs). */
export async function seedWorkspaceCase(workspaceId: string, d: { ref: string; seller: string; mode: "live" | "simulation"; label: string }) {
  const existing = (await q<{ id: string }>("SELECT id FROM cases WHERE workspace_id=$1 AND kind='thread' AND thread_role='primary' AND archived_at IS NULL ORDER BY created_at LIMIT 1", [workspaceId]))[0];
  if (existing) return existing.id;
  const id = `case-${workspaceId.slice(3, 11)}-${randomBytes(3).toString("hex")}`;
  await q("INSERT INTO cases(id,invoice_ref,seller,mode,label,status,kind,thread_role,workspace_id) VALUES($1,$2,$3,$4,$5,'awaiting_question','thread','primary',$6)", [id, d.ref, d.seller, d.mode, d.label, workspaceId]);
  await q("INSERT INTO buyer_links(token,case_id) VALUES($1,$2)", [randomBytes(18).toString("base64url"), id]);
  await audit(id, "system", "seed_workspace_case", { workspace_id: workspaceId });
  return id;
}

/** The current primary Relaydesk thread on the live sandbox invoice (newest unarchived) in one workspace (null = operator showcase). */
export async function currentLiveThread(workspaceId: string | null = null): Promise<string | undefined> {
  const r = await q<{ id: string }>("SELECT id FROM cases WHERE seller='Relaydesk' AND mode='live' AND kind='thread' AND thread_role='primary' AND archived_at IS NULL AND workspace_id IS NOT DISTINCT FROM $1 ORDER BY created_at DESC LIMIT 1", [workspaceId]);
  return r[0]?.id;
}

/**
 * Bind a freshly finalized sandbox invoice to a conversation thread. An unbound primary thread is bound in place;
 * a thread already bound to an earlier invoice is archived (history kept) and a new primary thread with a new buyer link is created.
 */
export async function bindLiveThread(b: Binding, actor: string) {
  const cur = await currentLiveThread();
  if (cur) {
    const existing = await boundInvoice(cur);
    if (!existing || existing.invoice_id === b.invoice_id) {
      await q("UPDATE cases SET stripe_binding=$2, updated_at=now() WHERE id=$1", [cur, JSON.stringify(b)]);
      await audit(cur, actor, "bind_invoice", { invoice_id: b.invoice_id, run_id: b.run_id });
      return { case_id: cur, created: false };
    }
    await q("UPDATE cases SET archived_at=now(), updated_at=now() WHERE kind='thread' AND seller='Relaydesk' AND mode='live' AND archived_at IS NULL AND workspace_id IS NULL AND stripe_binding->>'invoice_id' <> $1", [b.invoice_id]);
    await audit(cur, actor, "archive_thread", { replaced_by_invoice: b.invoice_id });
  }
  const id = `case-nq-${randomBytes(3).toString("hex")}`;
  await q("INSERT INTO cases(id,invoice_ref,seller,mode,label,status,kind,thread_role,stripe_binding) VALUES($1,'INV-NQ-11','Relaydesk','live',$2,'awaiting_question','thread','primary',$3)",
    [id, `Relaydesk · North Quay UK Billing · INV-NQ-11 (sandbox run ${b.run_id ?? ""})`.trim(), JSON.stringify(b)]);
  await q("INSERT INTO buyer_links(token,case_id) VALUES($1,$2)", [randomBytes(18).toString("base64url"), id]);
  await audit(id, actor, "bind_invoice", { invoice_id: b.invoice_id, run_id: b.run_id, new_thread: true });
  return { case_id: id, created: true };
}

/** A second conversation thread on the same invoice and buyer (independent question, events and decision). */
export async function createSecondThread(parentId: string, actor: string) {
  const p = await getCase(parentId);
  if (!p || p.kind !== "thread") throw new Error("Unknown thread");
  const id = `case-nq-b-${randomBytes(3).toString("hex")}`;
  await q("INSERT INTO cases(id,invoice_ref,seller,mode,label,status,kind,thread_role,stripe_binding,workspace_id) VALUES($1,$2,$3,$4,$5,'awaiting_question','thread','secondary',$6,$7)",
    [id, p.invoice_ref, p.seller, p.mode, `${p.seller} · follow-up thread on ${p.invoice_ref}`, p.stripe_binding ? JSON.stringify(p.stripe_binding) : null, p.workspace_id]);
  const token = randomBytes(18).toString("base64url");
  await q("INSERT INTO buyer_links(token,case_id) VALUES($1,$2)", [token, id]);
  await audit(id, actor, "create_thread", { parent: parentId });
  return { id, token };
}

export async function listCases(workspaceId: string | null = null) {
  return q<CaseRow & { buyer_token: string }>("SELECT c.*, (SELECT token FROM buyer_links b WHERE b.case_id=c.id LIMIT 1) buyer_token FROM cases c WHERE c.workspace_id IS NOT DISTINCT FROM $1 ORDER BY c.created_at, c.id", [workspaceId]);
}
export async function getCase(id: string) {
  return (await q<CaseRow>("SELECT * FROM cases WHERE id=$1", [id]))[0];
}
export async function caseByToken(token: string) {
  return (await q<CaseRow>("SELECT c.* FROM buyer_links b JOIN cases c ON c.id=b.case_id WHERE b.token=$1", [token]))[0];
}
export async function caseEvents(id: string): Promise<(CaseEvent & { delivered_by: string; delivered_at: string })[]> {
  return q("SELECT event_id, at, source, type, payload, delivered_by, delivered_at FROM case_events WHERE case_id=$1 ORDER BY seq", [id]);
}
export async function latestResult(id: string) {
  return (await q<{ revision: number; result: CaseResult & { draft?: Draft; invoice_source_note?: string }; computed_at: string }>("SELECT revision, result, computed_at FROM case_results WHERE case_id=$1 ORDER BY revision DESC LIMIT 1", [id]))[0];
}
export async function approvalsFor(id: string) {
  return q<{ revision: number; status: string; amount_minor: string; credit_note_id: string | null; idempotency_key: string; approved_by: string; approved_at: string; action: string; detail: Record<string, unknown> | null }>("SELECT * FROM approvals WHERE case_id=$1 ORDER BY revision", [id]);
}
export async function paymentsFor(invoiceId: string) {
  return q<{ status: string; amount_minor: string | null; payment_ref: string | null; verified: boolean; via: string; event_id: string | null; created_at: string; detail: unknown }>("SELECT * FROM payments WHERE invoice_id=$1 ORDER BY created_at", [invoiceId]);
}
export interface MessageRow { id: number; role: "buyer" | "analyst" | "assistant" | "system"; subject: string | null; body: string; created_at: string; client_msg_id: string | null; turn_id: number | null; visibility: string; meta: Record<string, unknown> | null }
export async function messagesFor(id: string) {
  return q<MessageRow>("SELECT * FROM messages WHERE case_id=$1 ORDER BY id", [id]);
}

export async function invoiceFor(c: CaseRow, raw: PgStore): Promise<{ inv: InvoiceSnapshot; note?: string }> {
  if (c.mode === "live") {
    const bound = await boundInvoice(c.id);
    if (bound && (stripeKeyKind() === "secret_test" || stripeKeyKind() === "restricted_test")) return { inv: await liveInvoiceSnapshot(raw, c.id) };
    return { inv: await fixtureInvoice(raw, c.invoice_ref), note: "Sandbox invoice not prepared yet. This is the simulated fixture bill." };
  }
  return { inv: await fixtureInvoice(raw, c.invoice_ref) };
}

function statusFor(r: CaseResult, approved: boolean) {
  if (approved) return undefined;
  switch (r.decision.outcome) {
    case "identity_hold": return "identity_hold";
    case "evidence_hold": return "evidence_hold";
    case "explain_no_change": return "awaiting_reply";
    default: return "awaiting_approval";
  }
}

/** Recompute the case from sources + delivered events; persists a new revision, relationships and AI runs. */
export async function recompute(caseId: string, actor: string) {
  const c = await getCase(caseId);
  if (!c) throw new Error("Unknown case");
  if(c.workspace_id) {
    const ws=(await q<{vendor:string;connections:Record<string,string>}>("SELECT vendor,connections FROM workspaces WHERE id=$1",[c.workspace_id]))[0];
    const missing=missingEvidence(ws.vendor,ws.connections);
    if(missing.length)throw Error("Connect supporting records before investigating: "+missing.join(", ")+".");
  }
  const raw = await PgStore.forWorkspace(c.workspace_id);
  const { inv, note } = await invoiceFor(c, raw);
  if (inv.origin !== "stripe_live") {
    // Simulated approvals already applied to this simulated bill reduce what remains (no Stripe involved).
    for (const a of await approvalsFor(caseId)) if (a.status === "simulated_applied") { inv.prior_credit_minor += Number(a.amount_minor); inv.amount_remaining_minor -= Number(a.amount_minor); }
  }
  const events = await caseEvents(caseId);
  // What-if runs choose how memory applies (use | ignore | revoked) and never write memory use.
  let memory = await memoryFor(c.workspace_id, inv.seller, inv.erp_debtor_id);
  if (c.kind === "whatif") memory = c.memory_mode === "ignore" ? [] : c.memory_mode === "revoked" ? memory.map((f) => ({ ...f, status: "revoked" as const, revoke_reason: f.revoke_reason ?? "what-if: memory revoked" })) : memory;
  const result = await runCase({ raw, invoice: inv, events, extractor: openaiExtract, memory });
  const stored = { ...result, invoice_source_note: note };
  const approvals = await approvalsFor(caseId);
  const appliedAny = approvals.some((a) => a.status === "applied" || a.status === "simulated_applied");
  const completed = await tx(async (cl) => {
    const rev = (await cl.query("UPDATE cases SET revision=revision+1, updated_at=now() WHERE id=$1 RETURNING revision", [caseId])).rows[0].revision as number;
    await cl.query("INSERT INTO case_results(case_id,revision,result) VALUES($1,$2,$3)", [caseId, rev, JSON.stringify(stored)]);
    for (const l of result.identity.links) for (const v of l.versions)
      await cl.query(`INSERT INTO relationships(case_id,revision,link_key,version,from_type,from_id,to_type,to_id,rel_type,status,source,source_record,source_version,effective_from,effective_through,confirmed_by,note)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [caseId, rev, l.key, v.version, l.from.type, l.from.id, l.to.type, l.to.id, l.rel, v.status, v.source, v.sourceRecord, v.sourceVersion, v.effectiveFrom ?? null, v.effectiveThrough ?? null, v.confirmedBy ?? null, v.note]);
    if (result.extraction) await cl.query("INSERT INTO ai_runs(case_id,revision,kind,model,status,output) VALUES($1,$2,'extraction',$3,$4,$5)", [caseId, rev, result.extraction.model ?? null, result.extraction.by, JSON.stringify(result.extraction)]);
    if (c.kind === "thread" && result.memory?.fact_id) {
      const o = result.memory.outcome === "revoked" ? "revoked_hold" : result.memory.outcome;
      await cl.query("INSERT INTO fact_uses(fact_id,case_id,revision,outcome,checks) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [result.memory.fact_id, caseId, rev, o, JSON.stringify(result.memory.checks)]);
    }
    if (c.workspace_id && c.kind === "thread" && result.question && result.identity.status === "verified" && result.usage &&
        ["propose_credit_note", "propose_draft_reduction", "explain_no_change"].includes(result.decision.outcome)) {
      await recordInvestigation(cl, c.workspace_id, caseId, rev);
    }
    const st = statusFor(result, appliedAny && result.decision.outcome === "explain_no_change");
    if (st && !c.closed_at) await cl.query("UPDATE cases SET status=$2 WHERE id=$1", [caseId, st]);
    await cl.query("INSERT INTO audit_log(case_id,actor,action,detail) VALUES($1,$2,'recompute',$3)", [caseId, actor, JSON.stringify({ revision: rev, outcome: result.decision.outcome, corrected_minor: result.decision.corrected_minor })]);
    return { revision: rev, result: stored };
  });
  // This commit is authoritative. A provider outage leaves a durable event for retry.
  if (c.workspace_id && c.kind === "thread" && result.question) await reportUsage(c.workspace_id).catch(() => undefined);
  return completed;
}

/** Deliver one event into a case. Replaying the same event ID changes nothing. */
export async function deliverEvent(caseId: string, e: CaseEvent, actor: string) {
  const ins = await q("INSERT INTO case_events(case_id,event_id,type,source,at,payload,delivered_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (case_id,event_id) DO NOTHING RETURNING event_id",
    [caseId, e.event_id, e.type, e.source, e.at, JSON.stringify(e.payload), actor]);
  if (!ins.length) return { duplicate: true as const };
  let followUp = false;
  if (e.type === "customer_message") {
    const p = e.payload as { subject?: string; body?: string; client_msg_id?: string };
    followUp = !!(await latestResult(caseId))?.result.question;
    await q("INSERT INTO messages(case_id,role,subject,body,event_id,client_msg_id) VALUES($1,'buyer',$2,$3,$4,$5) ON CONFLICT DO NOTHING", [caseId, p.subject ?? null, p.body ?? "", e.event_id, p.client_msg_id ?? `ev-${e.event_id}`.slice(0, 64)]);
    await q("UPDATE cases SET status='investigating' WHERE id=$1 AND status='awaiting_question'", [caseId]);
  }
  await audit(caseId, actor, "deliver_event", { event_id: e.event_id, type: e.type });
  // A follow-up question never recomputes: the approval target stays stable and a question cannot create a credit.
  if (followUp) return { duplicate: false as const, follow_up: true as const };
  return { duplicate: false as const, ...(await recompute(caseId, actor)) };
}

/** Isolated pre-approval simulation run copying the parent's delivered events (never bound to Stripe). */
export async function createSimulationRun(parentId: string, actor: string, memoryMode: "use" | "ignore" | "revoked" = "use") {
  const p = await getCase(parentId);
  if (!p) throw new Error("Unknown case");
  const id = `case-sim-${randomBytes(3).toString("hex")}`;
  await q("INSERT INTO cases(id,invoice_ref,seller,mode,label,status,parent_case_id,kind,memory_mode,workspace_id) VALUES($1,$2,$3,'simulation',$4,'awaiting_question',$5,'whatif',$6,$7)",
    [id, p.invoice_ref, p.seller, `What-if run of ${p.invoice_ref} (isolated, no Stripe writes, memory: ${memoryMode})`, parentId, memoryMode, p.workspace_id]);
  await q("INSERT INTO buyer_links(token,case_id) VALUES($1,$2)", [randomBytes(18).toString("base64url"), id]);
  for (const e of await caseEvents(parentId)) if (e.type === "customer_message")
    await q("INSERT INTO case_events(case_id,event_id,type,source,at,payload,delivered_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [id, e.event_id, e.type, e.source, e.at, JSON.stringify(e.payload), `copied from ${parentId}`]);
  await audit(id, actor, "create_simulation_run", { parent: parentId, memory_mode: memoryMode });
  await recompute(id, actor);
  return id;
}

export class ApprovalError extends Error {}

/**
 * Analyst approval of the proposed correction for one specific case revision.
 * Stable idempotency key per approved revision; replays return the original result with no new action.
 */
export async function approve(caseId: string, revision: number, actor: string) {
  const c = await getCase(caseId);
  if (!c) throw new ApprovalError("Unknown case");
  const key = `resolve-${caseId}-rev${revision}`;
  const existing = (await q<{ status: string; credit_note_id: string | null; detail: unknown }>("SELECT status, credit_note_id, detail FROM approvals WHERE idempotency_key=$1", [key]))[0];
  if (existing && existing.status !== "failed") {
    await audit(caseId, actor, "approve_replay", { revision, idempotency_key: key, status: existing.status });
    return { replay: true, ...existing };
  }

  const latest = await latestResult(caseId);
  if (!latest || latest.revision !== revision) throw new ApprovalError(`Revision ${revision} is not the latest (${latest?.revision}). Review the current revision.`);
  const r = latest.result;
  if (c.mode === "live" && r.invoice.origin !== "stripe_live") throw new ApprovalError("This live case is not bound to a Stripe sandbox invoice yet. Prepare it on /setup and recompute; use a simulation run for fixture-only approvals.");
  if (r.identity.status !== "verified") throw new ApprovalError("Identity is on hold — no financial action can be approved");
  const d = r.decision;
  if (d.outcome !== "propose_credit_note" && d.outcome !== "propose_draft_reduction") throw new ApprovalError(`Nothing to approve (${d.outcome})`);
  const amount = Math.abs(d.adjustment_minor ?? 0);
  if (!Number.isInteger(amount) || amount <= 0) throw new ApprovalError("Invalid amount");
  // Guard: an earlier approval for this case already applied? Then a new credit needs fresh evidence via recompute.
  const prior = (await approvalsFor(caseId)).filter((a) => a.status === "applied" || a.status === "simulated_applied");
  // An earlier credit on another thread of the same invoice never authorizes this one: the revision must already reflect it.
  if (r.invoice.stripe?.invoice_id) {
    const others = await q<{ case_id: string }>("SELECT a.case_id FROM approvals a JOIN cases c ON c.id=a.case_id WHERE a.status='applied' AND a.case_id<>$1 AND c.stripe_binding->>'invoice_id'=$2", [caseId, r.invoice.stripe.invoice_id]);
    if (others.length && r.invoice.prior_credit_minor === 0) throw new ApprovalError("Another thread already credited this invoice; recompute against current Stripe state first");
  }
  if (prior.length && d.outcome === "propose_credit_note" && r.invoice.prior_credit_minor === 0 && r.invoice.origin === "stripe_live")
    throw new ApprovalError("A credit was already applied; recompute against current Stripe state first");

  await q(`INSERT INTO approvals(case_id,revision,idempotency_key,approved_by,action,amount_minor,status) VALUES($1,$2,$3,$4,$5,$6,'pending')
    ON CONFLICT (case_id,revision) DO UPDATE SET status='pending', approved_at=now()`, [caseId, revision, key, actor, d.outcome, amount]);
  await audit(caseId, actor, "approve", { revision, amount, outcome: d.outcome });

  if (c.mode === "simulation" || r.invoice.origin !== "stripe_live") {
    const detail = { simulated: true, note: d.outcome === "propose_draft_reduction" ? `SIMULATED: draft ${r.invoice.invoice_ref} corrected from ${usd(d.original_minor)} to ${usd(d.corrected_minor!)}; finalization and payment are separate steps.` : `SIMULATED: credit of ${usd(amount)} recorded; no Stripe write.`, corrected_minor: d.corrected_minor };
    await q("UPDATE approvals SET status='simulated_applied', detail=$2 WHERE idempotency_key=$1", [key, JSON.stringify(detail)]);
    await q("UPDATE cases SET status='adjusted', updated_at=now() WHERE id=$1", [caseId]);
    if (d.outcome === "propose_draft_reduction") await postSystem(caseId, `simcredit:${key}`, `Upcoming bill reduced (simulated) · ${usd(amount)} · ${r.invoice.invoice_ref} set to ${usd(d.corrected_minor!)}, not yet issued`, { kind: "reduction", simulated: true, amount, corrected_minor: d.corrected_minor });
    else await postSystem(caseId, `simcredit:${key}`, `Credit posted (simulated) · ${usd(amount)} · balance now ${usd(r.invoice.amount_remaining_minor - amount)}`, { kind: "credit", simulated: true, amount, amount_remaining: r.invoice.amount_remaining_minor - amount });
    return { replay: false, status: "simulated_applied", credit_note_id: null, detail };
  }

  try {
    await requireVerifiedAccount();
    const st = stripe();
    const b = await boundInvoice(caseId);
    if (!b || b.invoice_id !== r.invoice.stripe?.invoice_id) throw new Error("Bound invoice changed since this revision");
    // Did an earlier attempt already succeed? (e.g. timeout after Stripe accepted the write)
    const notes = await issuedCreditNotes(b.invoice_id);
    let cn = notes.find((n) => n.metadata?.idempotency_key === key);
    const inv = await st.invoices.retrieve(b.invoice_id);
    if (!cn) {
      const priorCredits = notes.filter((n) => n.status === "issued").reduce((a, n) => a + n.amount, 0);
      if (inv.livemode) throw new Error("livemode invoice");
      if (inv.status !== "open") throw new Error(`Invoice is ${inv.status}; a pre-payment credit note needs an open invoice`);
      if (priorCredits !== r.invoice.prior_credit_minor || inv.amount_remaining !== r.invoice.amount_remaining_minor)
        throw new Error(`Stripe state changed since revision ${revision} (remaining ${inv.amount_remaining}, credits ${priorCredits}). Recompute before approving.`);
      if (amount > inv.amount_remaining) throw new Error("Credit exceeds remaining amount");
      cn = await st.creditNotes.create(creditNoteParams({ caseId, revision, key, actor, invoiceId: b.invoice_id, lineItemId: b.line_item_id, amount, r }), { idempotencyKey: key });
    }
    if (cn.livemode) throw new Error("livemode credit note");
    if (cn.amount !== amount || cn.status !== "issued") throw new Error(`Credit note ${cn.id} is ${cn.status} for ${cn.amount}, expected issued ${amount}`);
    const after = await st.invoices.retrieve(b.invoice_id);
    const detail = { credit_note: cn.id, credit_note_number: cn.number, amount: cn.amount, pdf: cn.pdf, invoice_total: after.total, amount_remaining: after.amount_remaining, invoice_status: after.status, livemode: cn.livemode };
    await q("UPDATE approvals SET status='applied', credit_note_id=$2, detail=$3 WHERE idempotency_key=$1", [key, cn.id, JSON.stringify(detail)]);
    await q("UPDATE cases SET status='credit_issued', updated_at=now() WHERE id=$1", [caseId]);
    await audit(caseId, "system", "credit_note_issued", detail);
    await postSystem(caseId, `credit:${cn.id}`, `Credit note posted · ${usd(cn.amount)} · balance now ${usd(after.amount_remaining)}`, { kind: "credit", credit_note: cn.number ?? cn.id, amount: cn.amount, amount_remaining: after.amount_remaining });
    return { replay: false, status: "applied", credit_note_id: cn.id, detail };
  } catch (e) {
    await q("UPDATE approvals SET status='failed', detail=$2 WHERE idempotency_key=$1", [key, JSON.stringify({ error: (e as Error).message })]);
    throw new ApprovalError((e as Error).message);
  }
}

/**
 * The credit-note request for an approved case revision. The line targets the invoice's metered line by ID; Stripe
 * rejects `description` on an `invoice_line_item` line ("You may only specify one of these parameters"), so the
 * explanation goes in the credit note's memo.
 */
export function creditNoteParams(a: { caseId: string; revision: number; key: string; actor: string; invoiceId: string; lineItemId: string; amount: number; r: CaseResult }) {
  const d = a.r.decision;
  const clauses = a.r.usage?.rule.clauses.map((x) => x.clause).join("/") ?? "the agreement";
  const ineligible = d.billed_units - (d.billable_units ?? 0);
  return {
    invoice: a.invoiceId,
    lines: [{ type: "invoice_line_item" as const, invoice_line_item: a.lineItemId, amount: a.amount }],
    memo: `Ineligible units under ${clauses}: ${ineligible.toLocaleString()} × ${usd(d.unit_amount_minor)}. ${d.billable_units?.toLocaleString()} eligible of ${d.billed_units.toLocaleString()} billed (Resolve case ${a.caseId} rev ${a.revision}).`.slice(0, 500),
    metadata: { case_id: a.caseId, case_revision: String(a.revision), idempotency_key: a.key, approved_by: a.actor, invoice_ref: a.r.invoice.invoice_ref },
  };
}

/** Re-fetch payment state for one bound invoice (explicit operator action; also used by the webhook). */
export async function refreshPayment(invoiceId: string, via: "refetch" | "webhook", eventId: string | null, expectedStatus?: "succeeded" | "failed") {
  await requireVerifiedAccount();
  const threads = await threadsForInvoice(invoiceId);
  if (!threads.length) throw new Error("Invoice is not bound to any thread");
  const pc = await verifyInvoicePayment(invoiceId);
  const owner = threads[0].id;
  if (pc.payment_verified) {
    await recordPayment(owner, invoiceId, "succeeded", via, true, pc.amount_paid, pc.payment_ref ?? null, eventId, pc);
    for (const t of threads) {
      await q("UPDATE cases SET status='resolved', closed_at=COALESCE(closed_at,now()), updated_at=now() WHERE id=$1", [t.id]);
      await postSystem(t.id, `paid:${invoiceId}`, `Payment received · ${usd(pc.amount_paid)} · invoice paid`, { kind: "payment", status: "succeeded", amount_paid: pc.amount_paid, ref: pc.payment_ref });
    }
  } else if (expectedStatus === "failed") {
    await recordPayment(owner, invoiceId, "failed", via, true, null, null, eventId, pc);
    for (const t of threads) await postSystem(t.id, `payfail:${eventId ?? Date.now()}`, `Payment failed · ${usd(pc.amount_remaining)} still due`, { kind: "payment", status: "failed", amount_remaining: pc.amount_remaining });
  }
  return pc;
}

/** Post a conversation event (credit posted, payment) once, keyed so replays add nothing. */
export async function postSystem(caseId: string, key: string, body: string, meta: Record<string, unknown>) {
  await q("INSERT INTO messages(case_id,role,body,client_msg_id,visibility,meta) VALUES($1,'system',$2,$3,'buyer',$4) ON CONFLICT DO NOTHING", [caseId, body, key, JSON.stringify(meta)]);
}

export async function metrics(workspaceId: string | null = null) {
  const [m] = await q<{ cases: string; closed: string; touches: string; handoffs: string; holds: string }>(`SELECT
    (SELECT count(*) FROM cases WHERE kind='thread' AND archived_at IS NULL AND workspace_id IS NOT DISTINCT FROM $1) cases,
    (SELECT count(*) FROM cases WHERE kind='thread' AND archived_at IS NULL AND workspace_id IS NOT DISTINCT FROM $1 AND (closed_at IS NOT NULL OR status IN ('adjusted','credit_issued','resolved'))) closed,
    (SELECT count(*) FROM audit_log a JOIN cases c ON c.id=a.case_id WHERE c.workspace_id IS NOT DISTINCT FROM $1 AND a.actor <> 'system' AND a.action IN ('approve','send_reply','deliver_event','recompute','confirm')) touches,
    (SELECT count(DISTINCT a.case_id) FROM audit_log a JOIN cases c ON c.id=a.case_id WHERE c.kind='thread' AND c.workspace_id IS NOT DISTINCT FROM $1 AND a.action='recompute' AND a.detail->>'outcome' IN ('identity_hold','evidence_hold')) handoffs,
    (SELECT count(*) FROM cases WHERE kind='thread' AND archived_at IS NULL AND workspace_id IS NOT DISTINCT FROM $1 AND status IN ('identity_hold','evidence_hold')) holds`, [workspaceId]);
  return m;
}

export { current };
