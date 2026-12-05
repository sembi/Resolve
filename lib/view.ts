export { usd } from "./engine/text";

export const caseStatusLabel: Record<string, string> = {
  awaiting_question: "Waiting for buyer", investigating: "Investigating", identity_hold: "Needs identity confirmation", evidence_hold: "Needs evidence",
  awaiting_approval: "Ready for approval", awaiting_reply: "Reply to buyer", adjusted: "Adjusted (simulated)", credit_issued: "Credit issued · awaiting payment", resolved: "Resolved · payment verified",
};
export const statusClass = (s: string) => (["resolved", "adjusted", "credit_issued", "verified", "applied", "simulated_applied", "succeeded", "paid"].includes(s) ? "b-ok" : ["identity_hold", "evidence_hold", "retracted", "failed"].includes(s) ? "b-bad" : ["superseded"].includes(s) ? "b-neutral" : "b-warn");

const humanize = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Plain-language labels for graph node types. */
export const nodeType: Record<string, { label: string; icon: string }> = {
  bill: { label: "Bill", icon: "invoice" },
  billing_customer: { label: "Stripe customer", icon: "user" },
  erp_debtor: { label: "ERP customer account", icon: "bank" },
  agreement: { label: "Signed agreement", icon: "file" },
  crm_account: { label: "CRM account", icon: "users" },
  entitlement: { label: "Contract entitlement", icon: "key" },
  workspace: { label: "Product workspace", icon: "cube" },
  purchase_order: { label: "Purchase order", icon: "invoice" },
  site: { label: "Scheduled site", icon: "pin" },
  dispatch_site: { label: "Dispatch site", icon: "truck" },
};
export const nodeLabel = (t: string) => nodeType[t]?.label ?? humanize(t);
export const nodeIcon = (t: string) => nodeType[t]?.icon ?? "link";

/** How one record relates to the next, in words. */
export const relLabel: Record<string, string> = {
  billed_to: "is billed to",
  debtor_reference: "is posted in the ERP as",
  contracted_under: "buys under",
  commercial_alias_of: "is the sales-team name for",
  defines_entitlement: "grants",
  provisioned_to: "is switched on in",
  ordered_under: "orders under",
  schedules_site: "schedules delivery to",
  dispatched_as: "is served by",
};
export const rel = (r: string) => relLabel[r] ?? r.replace(/_/g, " ");

export const intentLabel: Record<string, string> = {
  disputes_eligibility_human_work: "Disputes billing for tickets the customer's own employees closed",
  disputes_eligibility_empty_pickups: "Disputes billing for empty-cart pickups, not deliveries",
  disputes_quantity: "Disputes the quantity billed",
  disputes_price: "Disputes the unit price",
  general_billing_question: "General question about the bill",
};
export const intent = (i: string) => intentLabel[i] ?? humanize(i);

export const outcomeLabel: Record<string, string> = {
  propose_credit_note: "Credit note", propose_draft_reduction: "Reduce draft bill", explain_no_change: "No change — explain", identity_hold: "Hold: confirm identity", evidence_hold: "Hold: missing evidence",
};
export const outcome = (o: string) => outcomeLabel[o] ?? humanize(o);

export const sourceLabel = (s: string) => {
  const m: Record<string, string> = { "stripe.live": "Stripe (live sandbox)", stripe: "Stripe", erp: "ERP", crm: "CRM", contracts: "Contract repository", provisioning: "Provisioning system", dispatch: "Dispatch system", product: "Product database", purchasing: "Purchasing" };
  const root = s.split(/[.:/]/)[0];
  return m[s] ?? m[root] ?? s;
};

export const when = (v: unknown) => {
  if (!v) return "";
  const d = new Date(String(v));
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }) + " UTC";
};
export const day = (v: string) => new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** One plain status per conversation thread (inbox and case header). */
export function threadStatus(status: string, outcome?: string): { label: string; tone: "info" | "ok" | "bad" | "warn" | "neutral" } {
  if (status === "resolved") return { label: "Paid", tone: "ok" };
  if ((status === "adjusted" || status === "credit_issued") && outcome === "propose_draft_reduction") return { label: "Draft corrected", tone: "ok" };
  if (status === "adjusted") return { label: "Credit posted (simulated)", tone: "ok" };
  if (status === "credit_issued") return { label: "Credit posted", tone: "ok" };
  if (status === "identity_hold" || outcome === "identity_hold") return { label: "On hold", tone: "bad" };
  if (status === "evidence_hold") return { label: "Needs evidence", tone: "bad" };
  if (outcome === "propose_credit_note" || outcome === "propose_draft_reduction") return { label: "Needs your approval", tone: "info" };
  if (status === "awaiting_question") return { label: "No question yet", tone: "neutral" };
  return { label: "Answered", tone: "neutral" };
}

