import { recordVersion, type ScopedStore } from "../sources/store";
import type { Row } from "../sources/catalog";
import { containsQuote, nameSuggests, norm, periodCovers, splitClauses } from "./text";
import type { AgreementInfo, CaseEvent, Candidate, CaseResult, Extraction, InvoiceSnapshot, Link, LinkVersion, NodeRef } from "./types";
import { current } from "./types";

type Identity = CaseResult["identity"];

const str = (r: Row | undefined, k: string) => (r ? String(r[k] ?? "") : "");

class LinkBook {
  links: Link[] = [];
  constructor(private at: string) {}
  add(key: string, from: NodeRef, to: NodeRef, rel: string, v: Omit<LinkVersion, "version" | "at">, authorizesScope = false) {
    const l: Link = { key, from, to, rel, authorizesScope, versions: [{ ...v, version: 1, at: this.at }] };
    this.links.push(l);
    return l;
  }
  get(key: string) { return this.links.find((l) => l.key === key); }
  revise(key: string, v: Omit<LinkVersion, "version">) {
    const l = this.get(key);
    if (!l) return;
    const prev = current(l);
    if (prev.status === "verified" && v.status === "verified") prev.status = "superseded";
    l.versions.push({ ...v, version: l.versions.length + 1 });
  }
  ok(key: string) { const l = this.get(key); return !!l && current(l).status === "verified"; }
}

function verified(source: string, rec: Row, sourceRecord: string, note: string, extra: Partial<LinkVersion> = {}): Omit<LinkVersion, "version" | "at"> {
  return { status: "verified", source, sourceRecord, sourceVersion: recordVersion(rec), note, ...extra };
}
function proposed(source: string, rec: Row, sourceRecord: string, note: string, extra: Partial<LinkVersion> = {}): Omit<LinkVersion, "version" | "at"> {
  return { status: "proposed", source, sourceRecord, sourceVersion: recordVersion(rec), note, ...extra };
}

export interface ChainResult {
  identity: Identity;
  book: LinkBook;
  agreement?: AgreementInfo;
  debtor?: Row;
  erpInvoice?: Row;
  aliasNames: string[];
}

/**
 * Seller-agnostic chain: bill → ERP open item → legal debtor → executed agreement → commercial aliases.
 * Every hop is a link built from an independent source record; nothing is pre-joined.
 */
export async function resolveCommercialChain(store: ScopedStore, inv: InvoiceSnapshot, now: string): Promise<ChainResult> {
  const book = new LinkBook(now);
  const aliasNames: string[] = [inv.customer_label];
  const hold = (reason: string, action: string): ChainResult => ({
    book, aliasNames,
    identity: { status: "hold", hold_reason: reason, required_action: action, links: book.links, path: [], candidates: [] },
  });
  const billNode: NodeRef = { type: "bill", id: inv.invoice_ref, label: inv.stripe?.invoice_id ?? "fixture bill" };
  const custNode: NodeRef = { type: "billing_customer", id: inv.stripe?.customer_id ?? inv.customer_alias, label: inv.customer_label };
  book.add("bill:customer", billNode, custNode, "billed_to", {
    status: "verified", source: inv.origin === "stripe_live" ? "stripe.live" : "stripe.baseline",
    sourceRecord: inv.stripe?.invoice_id ?? inv.invoice_ref, sourceVersion: "n/a",
    note: inv.origin === "stripe_live" ? "Customer on the live sandbox invoice" : "Customer alias on the logical fixture bill (simulated)",
  });

  // Stripe debtor reference → ERP open item
  const erpInv = (await store.rows("erp.invoices", { invoice_ref: inv.invoice_ref }))[0];
  const debtorNode: NodeRef = { type: "erp_debtor", id: inv.erp_debtor_id };
  if (!erpInv) return hold(`No ERP record for ${inv.invoice_ref}`, "Ask AR operations for the ERP open item");
  const debtorMatches = str(erpInv, "erp_account") === inv.erp_debtor_id;
  const amountMatches = Number(erpInv.gross_minor) === inv.total_minor;
  book.add("customer:debtor", custNode, debtorNode, "debtor_reference",
    debtorMatches && amountMatches
      ? verified("erp.invoices", erpInv, inv.invoice_ref, `Bill metadata debtor ${inv.erp_debtor_id} matches ERP ${erpInv.erp_status} item ${inv.invoice_ref} (${erpInv.currency} ${Number(erpInv.gross_minor) / 100})`, { effectiveFrom: inv.period_start })
      : proposed("erp.invoices", erpInv, inv.invoice_ref, `Mismatch: ERP account ${erpInv.erp_account}, gross ${erpInv.gross_minor} vs bill ${inv.total_minor}`));
  if (!debtorMatches || !amountMatches) return hold("Bill does not reconcile to the ERP item", "Reconcile the bill with ERP before investigating");

  const debtor = (await store.rows("erp.customer_master", { debtor_id: inv.erp_debtor_id, seller: inv.seller }))[0];
  if (!debtor) return hold(`Debtor ${inv.erp_debtor_id} is not a ${inv.seller} customer`, "Confirm the seller for this debtor");
  debtorNode.label = str(debtor, "bill_to_name");
  aliasNames.push(str(debtor, "bill_to_name"));

  const agreementId = str(debtor, "signed_agreement");
  const idx = (await store.rows("contracts.index", { document_id: agreementId }))[0];
  const doc = (await store.rows("contracts.document", { document_id: agreementId }))[0];
  const agrNode: NodeRef = { type: "agreement", id: agreementId };
  if (!idx || !doc) return hold(`Agreement ${agreementId} not found in the contract repository`, "Request the executed agreement");
  const text = str(doc, "text");
  const executed = str(idx, "signature_status") === "executed";
  const inPeriod = periodCovers(str(idx, "effective_from"), str(idx, "effective_through"), inv.period_start, inv.period_end_exclusive);
  const namesSeller = norm(text).includes(norm(inv.seller));
  const namesDebtor = norm(text).includes(norm(str(debtor, "bill_to_name")));
  const ok = executed && inPeriod && namesSeller && namesDebtor;
  book.add("debtor:agreement", debtorNode, agrNode, "contracted_under",
    (ok ? verified : proposed)("erp.customer_master + contracts.index", { debtor, idx }, `${inv.erp_debtor_id} → ${agreementId}`,
      `Customer master names ${agreementId}; repository status ${str(idx, "signature_status")}, effective ${str(idx, "effective_from")}–${str(idx, "effective_through")}; text names seller "${inv.seller}"=${namesSeller} and bill-to "${str(debtor, "bill_to_name")}"=${namesDebtor}`,
      { effectiveFrom: str(idx, "effective_from"), effectiveThrough: str(idx, "effective_through") }));
  if (!ok) return hold("The agreement could not be verified for this debtor and period", "Request the executed agreement covering the billing period");

  // CRM aliases referencing the same executed agreement (descriptive only — never authorizing)
  for (const opp of await store.rows("crm.opportunities", { executed_order_form: agreementId })) {
    aliasNames.push(str(opp, "account_label"));
    book.add(`crm:${str(opp, "crm_account")}`, { type: "crm_account", id: str(opp, "crm_account"), label: str(opp, "account_label") }, agrNode, "commercial_alias_of",
      verified("crm.opportunities", opp, str(opp, "crm_account"), `CRM account "${str(opp, "account_label")}" references executed ${agreementId}. Alias only; does not authorize usage reads.`));
  }

  const agreement: AgreementInfo = {
    document_id: agreementId, signed_on: str(idx, "signed_on"), effective_from: str(idx, "effective_from"),
    effective_through: str(idx, "effective_through"), signature_status: str(idx, "signature_status"), text, clauses: splitClauses(text),
  };
  return {
    book, agreement, debtor, erpInvoice: erpInv, aliasNames,
    identity: {
      status: "hold", links: book.links, path: ["bill:customer", "customer:debtor", "debtor:agreement"], candidates: [],
      agreement: { document_id: agreementId, signed_on: agreement.signed_on, effective_from: agreement.effective_from, effective_through: agreement.effective_through },
    },
  };
}

/** IDs cited from the agreement, verified to appear verbatim in the cited clause. */
function citedIds(ex: Extraction, agreement: AgreementInfo, pattern: RegExp) {
  return ex.ids.filter((i) => pattern.test(i.id) && i.citation.doc_id === agreement.document_id && containsQuote(agreement.text, i.citation.quote) && i.citation.quote.includes(i.id));
}

/** Relaydesk: agreement → entitlement/schedule → dated provisioning activation → production workspace (tenant). */
export async function resolveTenant(store: ScopedStore, inv: InvoiceSnapshot, chain: ChainResult, ex: Extraction, events: CaseEvent[], now: string): Promise<Identity> {
  const { book, agreement } = chain;
  const identity = chain.identity;
  if (!agreement) return identity;
  const ents = new Set(citedIds(ex, agreement, /^ENT-\d+$/).map((i) => i.id));
  const schedules = new Set(citedIds(ex, agreement, /^SL-\d+$/).map((i) => i.id));
  const agrNode: NodeRef = { type: "agreement", id: agreement.document_id };
  for (const e of ents) {
    const c = citedIds(ex, agreement, /^ENT-\d+$/).find((i) => i.id === e)!;
    book.add(`agreement:${e}`, agrNode, { type: "entitlement", id: e }, "defines_entitlement",
      { status: "verified", source: "contracts.document", sourceRecord: `${agreement.document_id} ${c.citation.clause}`, sourceVersion: recordVersion({ document_id: agreement.document_id, text: agreement.text }), note: `Cited: “${c.citation.quote}” (${c.provenance})` });
  }
  if (!ents.size || !schedules.size) {
    return { ...identity, status: "hold", hold_reason: "The agreement's entitlement or provisioning schedule could not be cited", required_action: "Ask contract operations which entitlement this agreement covers" };
  }

  const activations = await store.rows("provisioning.activations", { seller: inv.seller });
  let authorized: { tenant: string; label: string; key: string } | undefined;
  for (const a of activations) {
    const id = str(a, "activation_id");
    const matches = ents.has(str(a, "entitlement")) && schedules.has(str(a, "source_schedule"));
    if (!matches) continue;
    const active = periodCovers(str(a, "active_from"), str(a, "active_through"), inv.period_start, inv.period_end_exclusive) && str(a, "environment") === "production";
    const key = `activation:${id}`;
    book.add(key, { type: "entitlement", id: str(a, "entitlement") }, { type: "workspace", id: str(a, "tenant_id"), label: str(a, "workspace_label") }, "provisioned_to",
      (active ? verified : proposed)("provisioning.activations", a, id,
        `${id} assigns ${str(a, "entitlement")} (schedule ${str(a, "source_schedule")}) to ${str(a, "workspace_label")} / ${str(a, "tenant_id")} (${str(a, "environment")}) ${str(a, "active_from")}–${str(a, "active_through")}`,
        { effectiveFrom: str(a, "active_from"), effectiveThrough: str(a, "active_through") }), true);
  }
  // Delivered provisioning events revise the link (versioned, never edited in place)
  for (const ev of events) {
    const p = ev.payload as Record<string, string>;
    const key = `activation:${p.activation_id}`;
    if (ev.type === "activation_link_retracted" && book.get(key)) {
      book.revise(key, { status: "retracted", source: ev.source, sourceRecord: ev.event_id, sourceVersion: "event", note: `Retracted: ${p.reason}`, eventId: ev.event_id, at: ev.at, effectiveFrom: p.effective_from });
    }
    if (ev.type === "activation_link_confirmed" && book.get(key)) {
      const rec = activations.find((a) => str(a, "activation_id") === p.activation_id)!;
      const consistent = rec && str(rec, "tenant_id") === p.tenant_id && str(rec, "entitlement") === p.entitlement && str(rec, "source_schedule") === p.source_schedule && ents.has(p.entitlement) && schedules.has(p.source_schedule);
      book.revise(key, consistent
        ? { status: "verified", source: `${ev.source} confirmation + provisioning.activations`, sourceRecord: `${ev.event_id} / ${p.activation_id}`, sourceVersion: recordVersion(rec), confirmedBy: p.checked_by, note: `Confirmed by ${p.checked_by}: ${p.entitlement}/${p.source_schedule} → ${p.tenant_id} from ${p.effective_from}. Matches the source activation and the agreement's cited clause.`, eventId: ev.event_id, at: ev.at, effectiveFrom: p.effective_from }
        : { status: "proposed", source: ev.source, sourceRecord: ev.event_id, sourceVersion: "event", note: "Confirmation does not match source records; not accepted", eventId: ev.event_id, at: ev.at });
    }
  }
  const authLinks = book.links.filter((l) => l.key.startsWith("activation:") && current(l).status === "verified");
  if (authLinks.length === 1) authorized = { tenant: authLinks[0].to.id, label: authLinks[0].to.label ?? "", key: authLinks[0].key };

  // Name-suggested candidates (names only suggest; verified links decide)
  const candidates: Candidate[] = [];
  for (const a of activations) {
    if (!nameSuggests(str(a, "workspace_label"), chain.aliasNames)) continue;
    const tenant = str(a, "tenant_id");
    const key = `activation:${str(a, "activation_id")}`;
    const link = book.get(key);
    const reasons = [`Workspace label "${str(a, "workspace_label")}" resembles ${chain.aliasNames.map((n) => `"${n}"`).join(", ")} (suggestion only)`];
    let verdict: Candidate["verdict"] = "unresolved";
    if (link && current(link).status === "verified" && authorized?.tenant === tenant) {
      verdict = "included";
      reasons.push(`${str(a, "activation_id")} v${current(link).version} verifies ${str(a, "entitlement")}/${str(a, "source_schedule")} cited in ${agreement.document_id}${current(link).confirmedBy ? `, confirmed by ${current(link).confirmedBy}` : ""}`);
    } else if (link && current(link).status === "retracted") {
      reasons.push(`${str(a, "activation_id")} was retracted (${current(link).note.replace(/^Retracted: /, "")}); no verified relationship remains`);
    } else if (!ents.has(str(a, "entitlement"))) {
      verdict = "excluded";
      const other = (await store.rows("contracts.document")).find((d) => str(d, "text").includes(str(a, "entitlement")));
      reasons.push(`${str(a, "activation_id")} assigns ${str(a, "entitlement")} / ${str(a, "source_schedule")}, which ${agreement.document_id} does not cite${other ? `; it is cited by ${str(other, "document_id")}, a separately contracted agreement` : ""}`);
    }
    candidates.push({ kind: "workspace", id: tenant, label: str(a, "workspace_label"), verdict, reasons });
  }

  if (!authorized) {
    return {
      ...identity, links: book.links, candidates, status: "hold",
      hold_reason: `No verified provisioning relationship links ${agreement.document_id} (${[...ents].join(", ")}) to a production workspace for the billing period. ${candidates.length} similarly named workspace(s) remain.`,
      required_action: "Confirm which workspace this agreement covers",
    };
  }
  store.grant(authorized.tenant, authorized.key);
  return {
    ...identity, links: book.links, candidates, status: "verified",
    path: [...identity.path, `agreement:${[...ents][0]}`, authorized.key],
    scope: { field: "tenant_id", value: authorized.tenant, label: authorized.label, via: authorized.key },
  };
}

/** Tideway: bill PO → service order schedule/site token (cross-checked with the signed schedule) → dispatch site. */
export async function resolveDispatchSite(store: ScopedStore, inv: InvoiceSnapshot, chain: ChainResult, ex: Extraction): Promise<Identity> {
  const { book, agreement } = chain;
  const identity = chain.identity;
  if (!agreement || !chain.erpInvoice) return identity;
  const po = str(chain.erpInvoice, "po_number");
  if (!po || (inv.purchase_order && inv.purchase_order !== po))
    return { ...identity, status: "hold", hold_reason: "Bill PO does not match the ERP PO", required_action: "Ask the buyer for the governing PO" };
  const so = (await store.rows("procurement.service_orders", { po }))[0];
  if (!so) return { ...identity, status: "hold", hold_reason: `No service order for PO ${po}`, required_action: "Request the PO" };
  const sched = `Schedule ${str(so, "schedule")}`;
  const clause = agreement.clauses.find((c) => c.id === sched);
  const sites = citedIds(ex, agreement, /^P-\d+$/).filter((i) => i.citation.clause === sched || clause?.text.includes(i.citation.quote));
  const pos = citedIds(ex, agreement, /^[A-Z]{2}-\d+$/).filter((i) => i.id === po);
  const siteToken = str(so, "site_token");
  const scheduleOk = !!clause && clause.text.includes(siteToken) && clause.text.includes(po) && sites.some((s) => s.id === siteToken) && pos.length > 0;
  const soOk = str(so, "agreement") === agreement.document_id && str(so, "erp_debtor") === inv.erp_debtor_id;
  const poNode: NodeRef = { type: "purchase_order", id: po };
  const siteNode: NodeRef = { type: "site", id: siteToken, label: clause?.text.split(".")[1]?.trim() };
  book.add("bill:po", { type: "erp_debtor", id: inv.erp_debtor_id }, poNode, "ordered_under",
    (soOk ? verified : proposed)("erp.invoices + procurement.service_orders", so, po, `ERP item ${inv.invoice_ref} carries PO ${po}; service order ${po} names ${str(so, "agreement")} ${sched}, debtor ${str(so, "erp_debtor")} (${str(so, "operator")})`));
  book.add("po:site", poNode, siteNode, "schedules_site",
    (scheduleOk ? verified : proposed)("contracts.document", { clause: clause?.text }, `${agreement.document_id} ${sched}`, clause ? `Signed ${sched}: “${clause.text}”` : `${sched} not found`));
  if (!soOk || !scheduleOk)
    return { ...identity, links: book.links, status: "hold", hold_reason: "The PO, schedule and site could not be verified together", required_action: "Request the signed service schedule for this PO" };

  const directory = await store.rows("dispatch.site_directory");
  const candidates: Candidate[] = [];
  let authorized: { site: string; label: string } | undefined;
  for (const d of directory) {
    const ds = str(d, "dispatch_site");
    const suggested = nameSuggests(`${str(d, "group_label")} ${str(d, "route_label")}`, chain.aliasNames);
    const tokenMatch = str(d, "billable_site_token") === siteToken;
    if (!suggested && !tokenMatch) continue;
    if (tokenMatch) {
      book.add(`site:${ds}`, siteNode, { type: "dispatch_site", id: ds, label: str(d, "route_label") }, "dispatched_as",
        verified("dispatch.site_directory", d, ds, `Dispatch directory maps billable token ${siteToken} to ${ds} “${str(d, "route_label")}”`), true);
      authorized = { site: ds, label: str(d, "route_label") };
      candidates.push({ kind: "dispatch_site", id: ds, label: str(d, "route_label"), verdict: "included", reasons: [`Token ${siteToken} from signed ${sched} and PO ${po}`] });
    } else {
      const otherSo = (await store.rows("procurement.service_orders", { site_token: str(d, "billable_site_token") }))[0];
      candidates.push({
        kind: "dispatch_site", id: ds, label: str(d, "route_label"), verdict: "excluded",
        reasons: [`Group label "${str(d, "group_label")}" matches the CRM group (suggestion only)`,
          otherSo ? `Token ${str(d, "billable_site_token")} belongs to PO ${str(otherSo, "po")}, Schedule ${str(otherSo, "schedule")}, billed to ${str(otherSo, "operator")} (${str(otherSo, "erp_debtor")}) — not this bill` : `Token ${str(d, "billable_site_token")} is not on PO ${po}`],
      });
    }
  }
  if (!authorized) return { ...identity, links: book.links, candidates, status: "hold", hold_reason: `No dispatch site carries token ${siteToken}`, required_action: "Confirm the dispatch site for this property" };
  store.grant(authorized.site, `site:${authorized.site}`);
  return {
    ...identity, links: book.links, candidates, status: "verified",
    path: [...identity.path, "bill:po", "po:site", `site:${authorized.site}`],
    scope: { field: "dispatch_site", value: authorized.site, label: authorized.label, via: `site:${authorized.site}` },
  };
}
