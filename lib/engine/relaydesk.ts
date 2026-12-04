import type { ScopedStore } from "../sources/store";
import type { Row } from "../sources/catalog";
import { parseUsdMinor } from "./text";
import type { AgreementInfo, CaseEvent, InvoiceSnapshot, UsageEvidence } from "./types";

const s = (r: Row, k: string) => String(r[k] ?? "");

export interface TicketClass {
  outbox: Row[]; lifecycle: Row[]; byTicket: Map<string, Row[]>; finalActor: Map<string, string>; reopened: Set<string>;
  distinct: string[]; eligible: string[]; humanClosed: string[]; unresolved: string[]; multi: string[]; extra: number;
  overlays: UsageEvidence["overlays_applied"];
}

/**
 * Per-ticket classification for the verified tenant in the billing period (§2 distinct per period; §3 final actor).
 * Reads only the verified tenant (ScopedStore enforces the grant). Delivered audit corrections apply as overlays.
 */
export async function classifyTickets(store: ScopedStore, inv: InvoiceSnapshot, tenant: string, events: CaseEvent[]): Promise<TicketClass> {
  const inPeriod = (t: string) => t >= inv.period_start && t < inv.period_end_exclusive;
  const outbox = (await store.rows("product.billing_outbox", { tenant_id: tenant })).filter((r) => inPeriod(s(r, "occurred_at")) && s(r, "meter_name") === inv.meter_name);
  const lifecycle = (await store.rows("product.lifecycle", { tenant_id: tenant })).map((r) => ({ ...r }));

  // Apply delivered product-audit corrections as overlays on the original activity (baseline untouched)
  const overlays: UsageEvidence["overlays_applied"] = [];
  for (const ev of events.filter((e) => e.type === "activity_actor_corrected")) {
    const p = ev.payload as Record<string, string>;
    if (p.tenant_id !== tenant) { overlays.push({ event_id: ev.event_id, description: `Ignored: event is for tenant ${p.tenant_id}, outside the verified scope` }); continue; }
    const act = lifecycle.find((a) => s(a, "activity_id") === p.activity_id && s(a, "ticket_id") === p.ticket_id);
    if (!act) { overlays.push({ event_id: ev.event_id, description: `Ignored: activity ${p.activity_id} not found` }); continue; }
    if (s(act, "actor_kind") !== p.old_actor_kind) { overlays.push({ event_id: ev.event_id, description: `No change: ${p.activity_id} actor already ${s(act, "actor_kind")}` }); continue; }
    act.actor_kind = p.new_actor_kind;
    overlays.push({ event_id: ev.event_id, description: `${p.ticket_id} activity ${p.activity_id}: final actor ${p.old_actor_kind} → ${p.new_actor_kind} (${p.audit_ref}: ${p.reason})` });
  }

  const byTicket = new Map<string, Row[]>();
  for (const e of outbox) byTicket.set(s(e, "ticket_id"), [...(byTicket.get(s(e, "ticket_id")) ?? []), e]);
  const finalActor = new Map<string, string>();
  const sorted = [...lifecycle].sort((a, b) => (s(a, "occurred_at") + s(a, "activity_id")).localeCompare(s(b, "occurred_at") + s(b, "activity_id")));
  const reopened = new Set<string>();
  for (const a of sorted) {
    if (s(a, "action") === "resolved") finalActor.set(s(a, "ticket_id"), s(a, "actor_kind"));
    if (s(a, "action") === "reopened") reopened.add(s(a, "ticket_id"));
  }
  const distinct = [...byTicket.keys()];
  return {
    outbox, lifecycle, byTicket, finalActor, reopened, distinct, overlays,
    eligible: distinct.filter((t) => finalActor.get(t) === "ai"),
    humanClosed: distinct.filter((t) => finalActor.get(t) && finalActor.get(t) !== "ai"),
    unresolved: distinct.filter((t) => !finalActor.get(t)),
    multi: distinct.filter((t) => byTicket.get(t)!.length > 1),
    extra: outbox.length - distinct.length,
  };
}

/** One ticket explained: how often it was billed, who finally resolved it, and what §2/§3 allow. */
export function ticketVerdict(c: TicketClass, ticket: string, unitMinor: number) {
  const emissions = c.byTicket.get(ticket) ?? [];
  const actor = c.finalActor.get(ticket) ?? null;
  const allowedUnits = emissions.length && actor === "ai" ? 1 : 0;
  return {
    ticket_id: ticket, emissions: emissions.length, billed_minor: emissions.length * unitMinor,
    final_actor: actor, reopened: c.reopened.has(ticket), allowed_units: allowedUnits, allowed_minor: allowedUnits * unitMinor,
    over_minor: (emissions.length - allowedUnits) * unitMinor,
    emission_ids: emissions.map((e) => s(e, "emission_id")),
    lifecycle: c.lifecycle.filter((a) => s(a, "ticket_id") === ticket).map((a) => ({ activity_id: s(a, "activity_id"), action: s(a, "action"), actor_kind: s(a, "actor_kind"), occurred_at: s(a, "occurred_at") })),
  };
}

/**
 * §2 distinct tickets per UTC billing period; §3 only autonomous final resolution counts.
 */
export async function relaydeskUsage(store: ScopedStore, inv: InvoiceSnapshot, agreement: AgreementInfo, tenant: string, events: CaseEvent[]): Promise<UsageEvidence & { unit_price_minor: number | null }> {
  const c = await classifyTickets(store, inv, tenant, events);
  const { outbox, lifecycle, byTicket, reopened, distinct, eligible, humanClosed, unresolved, extra, multi, overlays } = c;
  const reopenedEligible = eligible.filter((t) => reopened.has(t)).length;

  const clause = (id: string) => agreement.clauses.find((c) => c.id === id)?.text ?? "";
  const unitPrice = parseUsdMinor(clause("§1"));

  // Representative evidence: a handoff ticket that was also emitted twice
  const example = humanClosed.find((t) => byTicket.get(t)!.length > 1) ?? humanClosed[0];
  const examples: UsageEvidence["examples"] = [];
  if (example) {
    const runs = await store.rows("product.agent_runs", { tenant_id: tenant, ticket_id: example });
    examples.push(
      { title: `Agent run → ticket ${example}`, rows: runs },
      { title: `Ticket ${example} lifecycle (raw activity)`, rows: lifecycle.filter((a) => s(a, "ticket_id") === example) },
      { title: `Billing outbox emissions for ${example}`, rows: byTicket.get(example)!, caption: `${byTicket.get(example)!.length} emission IDs for one ticket; counted at most once (§2) and excluded because an employee resolved it (§3).` },
    );
  }

  // Mechanism: producer version → deployment → read-only code snapshot
  const versions = [...new Set(multi.flatMap((t) => byTicket.get(t)!.slice(1).map((e) => s(e, "producer_version"))))];
  let mechanism: UsageEvidence["mechanism"];
  for (const v of versions) {
    const dep = (await store.rows("engineering.deployments", { version: v }))[0];
    if (!dep) continue;
    const snap = (await store.rows("engineering.snapshot", { path: s(dep, "snapshot_path") }))[0];
    mechanism = {
      deployment: dep, snapshot_path: s(dep, "snapshot_path"), snapshot: snap ? s(snap, "text") : "(snapshot not available)",
      note: `Extra emissions were produced by ${v}; deployment log points to commit ${s(dep, "commit")}. The snapshot emits on closure with no final-actor check and gives a replay a new ID. This explains a possible mechanism; lifecycle evidence and the signed unit (§2–§3) decide which charges qualify.`,
    };
  }
  const versionCounts: Record<string, number> = {};
  for (const e of outbox) versionCounts[s(e, "producer_version")] = (versionCounts[s(e, "producer_version")] ?? 0) + 1;

  return {
    unit_price_minor: unitPrice,
    rule: {
      clauses: ["§2", "§3"].map((id) => ({ doc_id: agreement.document_id, clause: id, quote: clause(id) })),
      statement: "Count each distinct ticket once per UTC billing period; bill only tickets whose final resolution was autonomous (AI). Employee-resolved handoffs are excluded.",
    },
    funnel: [
      { label: "Outbox emissions in period", value: outbox.length, note: Object.entries(versionCounts).map(([k, v]) => `${k}: ${v}`).join(" · ") },
      { label: "Extra emissions for the same ticket", value: -extra, note: `${multi.length} tickets emitted more than once` },
      { label: "Distinct tickets", value: distinct.length, note: `${reopened.size} reopened tickets counted once` },
      { label: "Final resolution by customer employee (handoff)", value: -humanClosed.length },
      ...(unresolved.length ? [{ label: "No resolution recorded", value: -unresolved.length }] : []),
      { label: "Eligible autonomous resolutions", value: eligible.length, note: `${reopenedEligible} of them were reopened and re-resolved by the agent` },
    ],
    billable_units: eligible.length,
    examples,
    mechanism,
    overlays_applied: overlays,
  };
}
