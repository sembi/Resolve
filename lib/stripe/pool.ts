import { randomBytes } from "node:crypto";
import { audit, q, tx } from "../db/pool";
import { stripeKeyKind } from "../env";
import { getState, setState } from "../db/pool";
import { checkAccount } from "./client";
import type { Binding } from "./live";
import { advancePrep, getPrep, retryPrep, startPrep, type Strategy } from "./prepare";

export interface PoolSlot { slot: string; status: "preparing" | "ready" | "claimed" | "failed"; invoice_id: string | null; binding: Binding | null; claimed_case: string | null; claimed_at: string | null; created_at: string; updated_at: string }

export async function listPool() {
  const slots = await q<PoolSlot>("SELECT * FROM sandbox_pool ORDER BY created_at");
  return Promise.all(slots.map(async (s) => {
    const p = await getPrep(s.slot);
    return { ...s, step: p?.step, prep_status: p?.status, message: p?.message, hosted_invoice_url: p?.hosted_invoice_url, invoice_number: p?.invoice_number };
  }));
}

export async function poolSummary() {
  const r = await q<{ status: string; n: string }>("SELECT status, count(*) n FROM sandbox_pool GROUP BY 1");
  const by = Object.fromEntries(r.map((x) => [x.status, Number(x.n)]));
  return { ready: by.ready ?? 0, preparing: by.preparing ?? 0, claimed: by.claimed ?? 0, failed: by.failed ?? 0, stripe_configured: stripeKeyKind() === "secret_test" || stripeKeyKind() === "restricted_test" };
}

/** Operator action: add N slots and start one preparation run per slot (each run is advanced by bounded calls). */
export async function addSlots(n: number, strategy: Strategy, actor: string) {
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("Prepare between 1 and 20 invoices at a time");
  const created: string[] = [];
  for (let i = 0; i < n; i++) {
    const slot = `pool-${randomBytes(4).toString("hex")}`;
    await q("INSERT INTO sandbox_pool(slot,status) VALUES($1,'preparing')", [slot]);
    await startPrep(strategy, false, slot);
    created.push(slot);
  }
  await audit(null, actor, "pool_add", { slots: created, strategy });
  return created;
}

/** Advance every preparing slot by one bounded step (the presenter page calls this repeatedly). */
export async function advancePool() {
  const slots = await q<{ slot: string }>("SELECT slot FROM sandbox_pool WHERE status='preparing' ORDER BY created_at LIMIT 5");
  const out = [];
  for (const s of slots) {
    if (!(await lease(`slot:${s.slot}`))) { out.push({ slot: s.slot, step: undefined, status: "busy", message: "Another request is advancing this slot" }); continue; }
    try { const p = await advancePrep(s.slot); out.push({ slot: s.slot, step: p.step, status: p.status, message: p.message }); }
    finally { await release(`slot:${s.slot}`); }
  }
  return out;
}

export async function retrySlot(slot: string) {
  const p = await retryPrep(slot);
  await q("UPDATE sandbox_pool SET status='preparing', updated_at=now() WHERE slot=$1 AND status='failed'", [slot]);
  return p;
}

/**
 * Bind one verified, unclaimed sandbox invoice to a judge's Relaydesk thread. Atomic: two concurrent claimers
 * can never receive the same invoice (row lock with SKIP LOCKED). Idempotent: a thread that already has a binding keeps it.
 */
export async function claimForCase(caseId: string, actor: string): Promise<{ claimed: boolean; binding: Binding | null; reason?: string }> {
  return tx(async (cl) => {
    const c = (await cl.query("SELECT id, mode, kind, seller, workspace_id, stripe_binding FROM cases WHERE id=$1 FOR UPDATE", [caseId])).rows[0];
    if (!c) throw new Error("Unknown case");
    if (c.stripe_binding) return { claimed: false, binding: c.stripe_binding as Binding, reason: "already bound" };
    if (!c.workspace_id || c.kind !== "thread" || c.mode !== "live" || c.seller !== "Relaydesk") return { claimed: false, binding: null, reason: "not a judge Relaydesk thread" };
    const slot = (await cl.query("SELECT slot, binding FROM sandbox_pool WHERE status='ready' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1")).rows[0];
    if (!slot) return { claimed: false, binding: null, reason: "No prepared sandbox invoice is available" };
    await cl.query("UPDATE sandbox_pool SET status='claimed', claimed_case=$2, claimed_at=now(), updated_at=now() WHERE slot=$1", [slot.slot, caseId]);
    await cl.query("UPDATE cases SET stripe_binding=$2, updated_at=now() WHERE id=$1", [caseId, JSON.stringify(slot.binding)]);
    await cl.query("INSERT INTO audit_log(case_id,actor,action,detail) VALUES($1,$2,'claim_invoice',$3)", [caseId, actor, JSON.stringify({ slot: slot.slot, invoice_id: slot.binding?.invoice_id })]);
    return { claimed: true, binding: slot.binding as Binding };
  });
}

/** Explicit "Continue simulated" when no sandbox invoice can be bound: the thread becomes a clearly labelled simulation. */
export async function continueSimulated(caseId: string, actor: string) {
  const r = await q("UPDATE cases SET mode='simulation', label=label || ' (simulated: no sandbox invoice)', updated_at=now() WHERE id=$1 AND mode='live' AND stripe_binding IS NULL AND workspace_id IS NOT NULL RETURNING id", [caseId]);
  if (!r.length) throw new Error("This thread is already bound to a sandbox invoice or already simulated");
  await audit(caseId, actor, "continue_simulated", {});
}

// ---------------------------------------------------------------------------------------------------------------
// Judge-driven supply. Provisioning is still explicit (a judge choosing Relaydesk or waiting on the AR step is the
// request), bounded per call, and serialized per slot by a short lease so two judges never advance the same slot.

/** Spare invoices (ready or preparing, unclaimed) kept for judges. 0 disables automatic provisioning. */
export const poolTarget = () => Math.max(0, Math.min(10, Number(process.env.JUDGE_POOL_TARGET ?? 2)));

/** Take a lease for `seconds`; returns false while another caller holds it. Stored in setup_state (no schema change). */
export async function lease(key: string, seconds = 55) {
  const r = await q(`INSERT INTO setup_state(key,value,updated_at) VALUES($1,'{"lease":true}',now())
    ON CONFLICT (key) DO UPDATE SET updated_at=now() WHERE setup_state.updated_at < now() - make_interval(secs => $2) RETURNING key`, [`lease:${key}`, seconds]);
  return r.length > 0;
}
export async function release(key: string) { await q("DELETE FROM setup_state WHERE key=$1", [`lease:${key}`]); }

/** Can this deployment create sandbox invoices? Uses the last stored account check (written by /presenter or any prepare step). */
export async function sandboxAvailable(): Promise<{ ok: boolean; reason?: string }> {
  const kind = stripeKeyKind();
  if (kind !== "secret_test" && kind !== "restricted_test") return { ok: false, reason: "stripe_not_configured" };
  let c = await getState<{ ok: boolean; reason?: string; checked_at?: string }>("stripe_account_check");
  // The read-only identity check runs again when missing or stale (10 min if it passed, 2 min if it failed).
  const age = c?.checked_at ? Date.now() - Date.parse(c.checked_at) : Infinity;
  if (!c || age > (c.ok ? 600_000 : 120_000)) {
    c = await checkAccount();
    await setState("stripe_account_check", c).catch(() => undefined);
  }
  if (!c?.ok) return { ok: false, reason: "account_not_verified" };
  return { ok: true };
}

/** Top the pool up to the spare target (bounded: at most 3 new slots per call; one refiller at a time). */
export async function ensureSupply(actor: string) {
  if (!poolTarget() || !(await sandboxAvailable()).ok) return [];
  if (!(await lease("pool_refill", 30))) return [];
  try {
    // Circuit breaker: repeated failures stop automatic provisioning until an operator looks at /presenter.
    const failed = Number((await q<{ n: string }>("SELECT count(*) n FROM sandbox_pool WHERE status='failed' AND updated_at > now() - interval '1 hour'"))[0].n);
    if (failed >= 3) return [];
    const spare = Number((await q<{ n: string }>("SELECT count(*) n FROM sandbox_pool WHERE status IN ('ready','preparing')"))[0].n);
    const need = Math.min(3, poolTarget() - spare);
    return need > 0 ? addSlots(need, "test_clock", actor) : [];
  } finally { await release("pool_refill"); }
}

/** Advance up to `n` preparing slots by one bounded step each, skipping any slot another caller is advancing. */
export async function advanceSome(n = 2) {
  const slots = await q<{ slot: string }>("SELECT slot FROM sandbox_pool WHERE status='preparing' ORDER BY created_at LIMIT 5");
  const out: { slot: string; step?: string; status?: string }[] = [];
  for (const s of slots) {
    if (out.length >= n) break;
    if (!(await lease(`slot:${s.slot}`))) continue;
    try { const p = await advancePrep(s.slot); out.push({ slot: s.slot, step: p.step, status: p.status }); }
    catch (e) { out.push({ slot: s.slot, status: `error: ${(e as Error).message.slice(0, 80)}` }); }
    finally { await release(`slot:${s.slot}`); }
  }
  return out;
}

const STEP_ORDER = ["start", "catalog", "customer", "report_usage", "await_usage", "close_period", "await_clock", "finalize", "done"];

/**
 * Judge-facing reservation: bind a ready invoice if one exists; otherwise make sure one is being prepared and
 * advance preparation by one bounded step. Returns only what a judge needs to see (no pool diagnostics).
 */
export async function reserveForCase(caseId: string, actor: string): Promise<{ state: "bound" | "preparing" | "unavailable" | "not_applicable"; binding?: Binding | null; progress?: { step: number; of: number }; claimed?: boolean }> {
  const first = await claimForCase(caseId, actor);
  if (first.binding) return { state: "bound", binding: first.binding, claimed: first.claimed };
  if (first.reason === "not a judge Relaydesk thread") return { state: "not_applicable" };
  const avail = await sandboxAvailable();
  if (!avail.ok) return { state: "unavailable" };
  await ensureSupply(actor);
  await advanceSome(2);
  const again = await claimForCase(caseId, actor);
  if (again.binding) return { state: "bound", binding: again.binding, claimed: again.claimed };
  const lead = (await q<{ slot: string }>("SELECT slot FROM sandbox_pool WHERE status='preparing' ORDER BY created_at LIMIT 1"))[0];
  if (!lead) return { state: "unavailable" };
  const p = await getPrep(lead.slot);
  return { state: "preparing", progress: { step: Math.max(1, STEP_ORDER.indexOf(p?.step ?? "start") + 1), of: STEP_ORDER.length } };
}
