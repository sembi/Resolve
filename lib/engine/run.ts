import { ScopedStore, type RawStore } from "../sources/store";
import { deterministicExtract, validateExtraction } from "./extract";
import { resolveCommercialChain, resolveDispatchSite, resolveTenant } from "./identity";
import { relaydeskUsage } from "./relaydesk";
import { tidewayUsage } from "./tideway";
import { usd } from "./text";
import type { CaseEvent, CaseResult, Decision, Extraction, Extractor, InvoiceSnapshot, MemoryCheck, ReviewedFact } from "./types";
import { current } from "./types";
import { SELLER_ADAPTERS } from "../sources/catalog";

/** Build the logical (simulated) bill from the Stripe fixture baseline. Live cases use the real Stripe invoice instead. */
export async function fixtureInvoice(raw: RawStore, invoiceRef: string): Promise<InvoiceSnapshot> {
  const r = (await raw.rows("stripe.baseline", { invoice_ref: invoiceRef }))[0];
  if (!r) throw new Error(`Unknown invoice ${invoiceRef}`);
  const md = (r.metadata ?? {}) as Record<string, string>;
  const total = Number(r.subtotal_minor);
  return {
    origin: "fixture_simulated", invoice_ref: invoiceRef, seller: md.seller, erp_debtor_id: md.erp_debtor_id, purchase_order: md.purchase_order,
    customer_label: String(r.display_label ?? r.customer_alias), customer_alias: String(r.customer_alias),
    status: String(r.status ?? "draft"), kind: r.kind as InvoiceSnapshot["kind"], currency: String(r.currency),
    period_start: String(r.period_start), period_end_exclusive: String(r.period_end_exclusive), meter_name: String(r.meter_name),
    unit_amount_minor: Number(r.unit_amount_minor), quantity: Number(r.quantity), line_amount_minor: total, total_minor: total,
    amount_remaining_minor: r.amount_remaining_minor != null ? Number(r.amount_remaining_minor) : total, prior_credit_minor: 0,
  };
}

export interface RunInput {
  raw: RawStore;
  invoice: InvoiceSnapshot;
  events: CaseEvent[];
  extractor?: Extractor;
  now?: string;
  /** Reviewed customer matches on file for this seller (omitted or empty = none). */
  memory?: ReviewedFact[];
}

/**
 * Revalidate a remembered match against the links derived from current sources. Memory never replaces derivation:
 * it is reused only when the agreement version, the authorizing record version, the workspace and the period all still match.
 */
export function checkMemory(identity: CaseResult["identity"], invoice: InvoiceSnapshot, agreementId: string | undefined, memory: ReviewedFact[] = []): MemoryCheck {
  const facts = memory.filter((f) => f.seller === invoice.seller && f.debtor_id === invoice.erp_debtor_id && f.agreement_id === agreementId)
    .sort((a, b) => (a.status === b.status ? b.id - a.id : a.status === "active" ? -1 : 1));
  const f = facts[0];
  if (!f) return { outcome: "none", checks: [], message: "No reviewed customer match on file; matched from source records." };
  if (f.status === "revoked") return { outcome: "revoked", fact_id: f.id, origin_case: f.origin_case, reviewer: f.reviewer, checks: [{ label: "Reviewed match is active", ok: false }],
    message: `The customer match reviewed in ${f.origin_case} was revoked${f.revoke_reason ? ` (${f.revoke_reason})` : ""}. Usage is not read until provisioning reconfirms ${f.source_record} for ${f.agreement_id}.` };
  const agr = identity.links.find((l) => l.key.startsWith("agreement:"));
  const auth = identity.links.find((l) => l.key === f.link_key);
  const cv = auth ? current(auth) : undefined;
  const covers = (!f.effective_from || f.effective_from <= invoice.period_start) && (!f.effective_through || f.effective_through >= invoice.period_end_exclusive.slice(0, 10) || f.effective_through >= invoice.period_end_exclusive);
  const checks = [
    { label: `Agreement ${f.agreement_id} unchanged since review`, ok: !!agr && current(agr).sourceVersion === f.agreement_version },
    { label: `${f.source_record} still verified, same record version`, ok: !!cv && cv.status === "verified" && cv.sourceVersion === f.source_version },
    { label: `Workspace ${f.scope_label ?? f.scope_value} is the one derived today`, ok: identity.status === "verified" && identity.scope?.value === f.scope_value },
    { label: "Effective period covers this bill", ok: covers },
  ];
  if (checks.every((c) => c.ok)) return { outcome: "reused", fact_id: f.id, origin_case: f.origin_case, reviewer: f.reviewer, checks,
    message: `Used the ${f.scope_label ?? f.scope_value} workspace confirmed in ${f.origin_case}. Current agreement and activation checked.` };
  return { outcome: "invalidated", fact_id: f.id, origin_case: f.origin_case, reviewer: f.reviewer, checks,
    message: `The match reviewed in ${f.origin_case} no longer holds (${checks.filter((c) => !c.ok).map((c) => c.label.toLowerCase()).join("; ")}). Re-derived from current source records.` };
}

export async function runCase({ raw, invoice, events, extractor, now = new Date().toISOString(), memory }: RunInput): Promise<CaseResult> {
  const store = new ScopedStore(raw, invoice.seller);
  const question = [...events].reverse().find((e) => e.type === "customer_message")?.payload as { body?: string } | undefined;
  const chain = await resolveCommercialChain(store, invoice, now);

  let extraction: Extraction | undefined;
  if (chain.agreement) {
    const input = { question: question?.body ?? "", invoice, agreement: { document_id: chain.agreement.document_id, text: chain.agreement.text, clauses: chain.agreement.clauses } };
    try {
      extraction = extractor ? validateExtraction(await extractor(input), input) : await deterministicExtract(input);
    } catch (e) {
      extraction = await deterministicExtract(input, `OpenAI extraction unavailable (${(e as Error).message}); deterministic citation scan used.`);
    }
    // Cross-check: IDs present in the signed text that the model missed are added with deterministic provenance.
    if (extraction.by === "openai") {
      const det = await deterministicExtract(input);
      for (const d of det.ids) if (!extraction.ids.some((i) => i.id === d.id)) { extraction.ids.push(d); extraction.notes.push(`Deterministic scan added ${d.id} (${d.citation.clause}) not returned by the model.`); }
    }
  }

  const scopeKind = SELLER_ADAPTERS[invoice.seller]?.operationalScope;
  let identity = chain.identity;
  if (chain.agreement && extraction) {
    identity = scopeKind === "tenant"
      ? await resolveTenant(store, invoice, chain, extraction, events, now)
      : await resolveDispatchSite(store, invoice, chain, extraction);
  }

  // Remembered match: revalidated before any usage read. A revoked match holds the case before usage is read.
  const mem = chain.agreement ? checkMemory(identity, invoice, chain.agreement.document_id, memory) : undefined;
  if (mem?.outcome === "revoked") {
    identity = { ...identity, status: "hold", scope: undefined, hold_reason: mem.message, required_action: `Provisioning must reconfirm the workspace for ${chain.agreement!.document_id}` };
  }

  const base = { currency: invoice.currency, unit_amount_minor: invoice.unit_amount_minor, billed_units: invoice.quantity, original_minor: invoice.line_amount_minor, simulated: invoice.origin !== "stripe_live" };
  let usage: CaseResult["usage"];
  let decision: Decision;
  if (identity.status !== "verified" || !identity.scope || !chain.agreement) {
    decision = { ...base, outcome: "identity_hold", corrected_minor: null, adjustment_minor: null, remaining_after_minor: null, billable_units: null,
      rationale: `Identity hold — ${identity.hold_reason ?? "relationship not verified"}. No account-scoped usage was read and no money movement is proposed. Next: ${identity.required_action ?? "provide evidence"}.` };
  } else {
    const u = scopeKind === "tenant"
      ? await relaydeskUsage(store, invoice, chain.agreement, identity.scope.value, events)
      : await tidewayUsage(store, invoice, chain.agreement, identity.scope.value);
    usage = u;
    if (u.unit_price_minor !== invoice.unit_amount_minor) {
      decision = { ...base, outcome: "evidence_hold", corrected_minor: null, adjustment_minor: null, remaining_after_minor: null, billable_units: u.billable_units,
        rationale: `Signed unit price ${u.unit_price_minor ?? "?"} does not match billed unit price ${invoice.unit_amount_minor}. Ask for the executed pricing schedule.` };
    } else {
      const corrected = u.billable_units * invoice.unit_amount_minor;
      const currentCharge = invoice.line_amount_minor - invoice.prior_credit_minor;
      const reduction = currentCharge - corrected;
      const isDraft = invoice.kind === "reviewable_usage_draft" || invoice.status === "draft";
      const outcome: Decision["outcome"] = reduction > 0 ? (isDraft ? "propose_draft_reduction" : "propose_credit_note") : "explain_no_change";
      decision = {
        ...base, outcome, corrected_minor: corrected, adjustment_minor: -Math.max(reduction, 0),
        remaining_after_minor: isDraft ? corrected : invoice.amount_remaining_minor - Math.max(reduction, 0), billable_units: u.billable_units,
        rationale: reduction > 0
          ? `${u.billable_units.toLocaleString()} billable × ${usd(invoice.unit_amount_minor)} = ${usd(corrected)} versus ${usd(currentCharge)} billed${invoice.prior_credit_minor ? " after prior credits" : ""}. ${isDraft ? `Reduce the draft by ${usd(reduction)}.` : `Issue one ${usd(reduction)} credit note against the metered line; keep the ${usd(invoice.total_minor)} original visible.`}`
          : `Billed amount ${usd(currentCharge)} is supported by ${u.billable_units.toLocaleString()} billable units. Explain the charge; no adjustment.`,
      };
    }
  }
  return {
    computed_at: now, invoice, question: question?.body, extraction, identity, usage, memory: mem, decision,
    access_log: store.log, events_applied: events.map((e) => e.event_id),
  };
}
