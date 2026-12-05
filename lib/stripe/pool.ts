import { randomBytes } from "node:crypto";
import { audit, q, tx } from "../db/pool";
import { stripeKeyKind } from "../env";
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
    const p = await advancePrep(s.slot);
    out.push({ slot: s.slot, step: p.step, status: p.status, message: p.message });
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
