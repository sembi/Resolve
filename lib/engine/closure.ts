import { recordVersion, type ScopedStore } from "../sources/store";
import type { Row } from "../sources/catalog";

/**
 * Closure-source authority for mirrored closures (the Learn step).
 *
 * A closure recorded by a sync connector (actor "sync_service") does not say who really closed the ticket.
 * Code computes no amount for such a ticket unless an Operations-reviewed finding says where the final closer
 * comes from for that connector version, the finding is active, and the connector record it was reviewed against
 * is unchanged and still the current version. Only then is the ticket's own help-desk audit row read.
 */

export interface ClosureFinding {
  id: number;
  status: "active" | "revoked";
  connector: string;
  version: string;
  /** recordVersion of the connector registry row the reviewer saw */
  source_version: string;
  rule: "final_closer_from_original_helpdesk_audit";
  effective_from: string | null;
  effective_through: string | null;
  reviewer: string;
  origin: string;
  revoke_reason?: string | null;
}

export interface ClosureRead { source: string; key: string; version: string; summary: string; record: Row }

export type ClosureOutcome =
  | { kind: "decided"; ticket: string; billed_minor: number; allowed_minor: number; adjustment_minor: number; final_closer: "customer_staff" | "support_ai" | "unknown"; via: "direct_actor" | "reviewed_finding"; finding?: ClosureFinding }
  | { kind: "needs_operations"; ticket: string; billed_minor: number; question: string; reason: string; finding?: ClosureFinding }
  | { kind: "not_found"; ticket: string; reason: string };

const s = (r: Row | undefined, k: string) => (r ? String(r[k] ?? "") : "");

export interface ClosureCheck { label: string; ok: boolean }

/** Does a finding authorize reading the help-desk audit for this mirrored closure? Every check is shown to the reviewer. */
export function findingChecks(f: ClosureFinding, closure: Row, connectorRow: Row | undefined, currentVersion: string): ClosureCheck[] {
  const at = s(closure, "occurred_at").slice(0, 10);
  return [
    { label: "Finding is active (not revoked)", ok: f.status === "active" },
    { label: `Finding covers ${s(closure, "connector")} ${s(closure, "connector_version")}`, ok: f.connector === s(closure, "connector") && f.version === s(closure, "connector_version") },
    { label: `${f.connector} is still on ${f.version} (current: ${currentVersion})`, ok: currentVersion === f.version },
    { label: "Connector record unchanged since review", ok: !!connectorRow && recordVersion(connectorRow) === f.source_version },
    { label: "Closure falls in the finding's effective period", ok: (!f.effective_from || at >= f.effective_from) && (!f.effective_through || at <= f.effective_through) },
  ];
}

export async function readClosure(store: ScopedStore, tenant: string, ticket: string) {
  const events = await store.rows("closure.events", { tenant_id: tenant, ticket_id: ticket });
  const billing = events.filter((e) => s(e, "kind") === "billing_emission");
  const closure = events.find((e) => s(e, "kind") === "closed");
  return { events, billing, closure, billed_minor: billing.reduce((a, e) => a + Number(e.units) * Number(e.unit_amount_minor), 0) };
}

/** The connector version in effect: the registry's current row, unless the workspace has recorded a simulated upgrade. */
export async function connectorState(store: ScopedStore, connector: string, upgradedTo?: string) {
  const rows = (await store.rows("closure.connectors")).filter((r) => s(r, "connector") === connector);
  const current = upgradedTo ?? s(rows.find((r) => s(r, "status") === "current"), "version");
  return { rows, current, row: (v: string) => rows.find((r) => s(r, "version") === v) };
}

export async function decideClosure(store: ScopedStore, tenant: string, ticket: string, finding: ClosureFinding | undefined, upgradedTo?: string): Promise<{ outcome: ClosureOutcome; reads: ClosureRead[]; checks: ClosureCheck[] }> {
  const reads: ClosureRead[] = [];
  const c = await readClosure(store, tenant, ticket);
  if (!c.closure) return { outcome: { kind: "not_found", ticket, reason: `No closure is recorded for ${ticket}` }, reads, checks: [] };
  for (const e of c.events) reads.push({ source: "closure.events", key: s(e, "event_id"), version: recordVersion(e), summary: `${s(e, "kind")} by ${s(e, "actor")} via ${s(e, "connector")} ${s(e, "connector_version")} at ${s(e, "occurred_at")}`, record: e });
  const unit = Number(c.billing[0]?.unit_amount_minor ?? 0);
  const actor = s(c.closure, "actor");
  if (actor !== "sync_service") {
    const closer = actor === "support_ai" ? "support_ai" : actor === "customer_staff" ? "customer_staff" : "unknown";
    const allowed = closer === "support_ai" ? Math.min(unit, c.billed_minor) : 0;
    return { outcome: { kind: "decided", ticket, billed_minor: c.billed_minor, allowed_minor: allowed, adjustment_minor: allowed - c.billed_minor, final_closer: closer, via: "direct_actor" }, reads, checks: [] };
  }
  const connector = s(c.closure, "connector");
  const version = s(c.closure, "connector_version");
  const question = `For ${connector} ${version}, where does the real final closer of a mirrored closure come from?`;
  if (!finding) {
    return { outcome: { kind: "needs_operations", ticket, billed_minor: c.billed_minor, question, reason: `The closure was mirrored by ${connector} ${version} (recorded as sync_service). No reviewed finding says where the real closer is recorded, so no amount is computed.` }, reads, checks: [] };
  }
  const st = await connectorState(store, connector, upgradedTo);
  const reg = st.row(finding.version);
  if (reg) reads.push({ source: "closure.connectors", key: `${connector}@${finding.version}`, version: recordVersion(reg), summary: `${connector} ${finding.version}: ${s(reg, "status")}${upgradedTo ? ` (simulated upgrade to ${upgradedTo})` : ""}`, record: reg });
  const checks = findingChecks(finding, c.closure, reg, st.current);
  if (!checks.every((x) => x.ok)) {
    return { outcome: { kind: "needs_operations", ticket, billed_minor: c.billed_minor, question, finding, reason: `The reviewed finding no longer applies (${checks.filter((x) => !x.ok).map((x) => x.label.toLowerCase()).join("; ")}). Operations must review it again.` }, reads, checks };
  }
  const audit = (await store.rows("closure.helpdesk_audit", { tenant_id: tenant, ticket_id: ticket }))[0];
  if (!audit) return { outcome: { kind: "needs_operations", ticket, billed_minor: c.billed_minor, question, finding, reason: `The help-desk audit has no row for ${ticket}.` }, reads, checks };
  reads.push({ source: "closure.helpdesk_audit", key: s(audit, "audit_id"), version: recordVersion(audit), summary: `${ticket} final closer: ${s(audit, "final_closer")} (${s(audit, "closer_detail")})`, record: audit });
  const fc = s(audit, "final_closer");
  const closer = fc === "support_ai" ? "support_ai" : fc === "customer_staff" ? "customer_staff" : "unknown";
  if (closer === "unknown") return { outcome: { kind: "needs_operations", ticket, billed_minor: c.billed_minor, question, finding, reason: `The audit row for ${ticket} does not name a recognised closer.` }, reads, checks };
  const allowed = closer === "support_ai" ? Math.min(unit, c.billed_minor) : 0;
  return { outcome: { kind: "decided", ticket, billed_minor: c.billed_minor, allowed_minor: allowed, adjustment_minor: allowed - c.billed_minor, final_closer: closer, via: "reviewed_finding", finding }, reads, checks };
}
