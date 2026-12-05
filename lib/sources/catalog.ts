/**
 * Source catalog: every raw fixture file the app may read, the native key of each record,
 * and the field (if any) that scopes it to an operational tenant or dispatch site.
 * Reviewer answer keys, the presenter inventory, the legacy seed map and the build brief
 * are intentionally absent: they are never runtime inputs.
 */
export type Row = Record<string, unknown>;

export type SourceName =
  | "stripe.baseline"
  | "erp.customer_master"
  | "erp.invoices"
  | "erp.purchase_orders"
  | "erp.cash_receipts"
  | "crm.opportunities"
  | "contracts.index"
  | "contracts.document"
  | "provisioning.activations"
  | "product.tickets"
  | "product.lifecycle"
  | "product.billing_outbox"
  | "product.agent_runs"
  | "engineering.deployments"
  | "engineering.snapshot"
  | "procurement.service_orders"
  | "dispatch.site_directory"
  | "dispatch.route_manifests"
  | "dispatch.billing_scans"
  | "dispatch.signed_receipts"
  | "closure.events"
  | "closure.helpdesk_audit"
  | "closure.connectors";

export interface SourceDef {
  name: SourceName;
  /** path relative to repo root */
  file: string;
  format: "csv" | "jsonl" | "markdown-docs" | "text-snapshot";
  key: (r: Row) => string;
  /** field that scopes records to an operational tenant/site; scoped reads require an identity grant */
  scopeField?: string;
  label: string;
}

const s = (f: string) => (r: Row) => String(r[f]);

export const SOURCES: SourceDef[] = [
  { name: "stripe.baseline", file: "fixtures/stripe/baseline.jsonl", format: "jsonl", key: s("invoice_ref"), label: "Stripe logical fixture bills" },
  { name: "erp.customer_master", file: "fixtures/erp/customer_master.csv", format: "csv", key: s("debtor_id"), label: "ERP customer master" },
  { name: "erp.invoices", file: "fixtures/erp/invoices.csv", format: "csv", key: s("invoice_ref"), label: "ERP invoices / open items" },
  { name: "erp.purchase_orders", file: "fixtures/erp/purchase_orders.csv", format: "csv", key: s("po_number"), label: "ERP purchase orders" },
  { name: "erp.cash_receipts", file: "fixtures/erp/cash_receipts.csv", format: "csv", key: s("receipt_id"), label: "ERP cash receipts" },
  { name: "crm.opportunities", file: "fixtures/crm/opportunities.csv", format: "csv", key: s("crm_account"), label: "CRM opportunities" },
  { name: "contracts.index", file: "fixtures/contracts/index.csv", format: "csv", key: s("document_id"), label: "Contract repository index" },
  { name: "contracts.document", file: "fixtures/contracts/index.csv", format: "markdown-docs", key: s("document_id"), label: "Executed agreement text" },
  { name: "provisioning.activations", file: "fixtures/provisioning/activations.csv", format: "csv", key: s("activation_id"), label: "Provisioning activations" },
  { name: "product.tickets", file: "data/import/product/tickets.jsonl", format: "jsonl", key: (r) => `${r.tenant_id}/${r.ticket_id}`, scopeField: "tenant_id", label: "Product DB · tickets" },
  { name: "product.lifecycle", file: "data/import/product/lifecycle.jsonl", format: "jsonl", key: s("activity_id"), scopeField: "tenant_id", label: "Product DB · ticket lifecycle" },
  { name: "product.billing_outbox", file: "data/import/product/billing_outbox.jsonl", format: "jsonl", key: s("emission_id"), scopeField: "tenant_id", label: "Product DB · billing outbox" },
  { name: "product.agent_runs", file: "data/import/product/agent_runs.jsonl", format: "jsonl", key: s("run_id"), scopeField: "tenant_id", label: "Product DB · agent runs" },
  { name: "engineering.deployments", file: "fixtures/engineering/deployments.jsonl", format: "jsonl", key: s("commit"), label: "Deployment log" },
  { name: "engineering.snapshot", file: "fixtures/engineering/repo/outcome_publisher.py", format: "text-snapshot", key: s("path"), label: "Read-only source snapshot" },
  { name: "procurement.service_orders", file: "fixtures/procurement/service_orders.csv", format: "csv", key: s("po"), label: "Procurement service orders" },
  { name: "dispatch.site_directory", file: "fixtures/dispatch/site_directory.csv", format: "csv", key: s("dispatch_site"), label: "Dispatch site directory" },
  { name: "dispatch.route_manifests", file: "fixtures/dispatch/route_manifests.csv", format: "csv", key: s("delivery_ref"), scopeField: "dispatch_site", label: "Dispatch route manifests" },
  { name: "dispatch.billing_scans", file: "fixtures/dispatch/billing_scans.csv", format: "csv", key: s("scan_id"), scopeField: "dispatch_site", label: "Dispatch billing scans" },
  { name: "closure.events", file: "fixtures/experiments/closure-sync/events.jsonl", format: "jsonl", key: s("event_id"), scopeField: "tenant_id", label: "Product DB · mirrored closure events (closure-sync)" },
  { name: "closure.helpdesk_audit", file: "fixtures/experiments/closure-sync/helpdesk_audit.csv", format: "csv", key: s("audit_id"), scopeField: "tenant_id", label: "Help-desk audit log" },
  { name: "closure.connectors", file: "fixtures/experiments/closure-sync/connectors.csv", format: "csv", key: (r) => `${r.connector}@${r.version}`, label: "Connector registry" },
  { name: "dispatch.signed_receipts", file: "fixtures/dispatch/signed_receipts.csv", format: "csv", key: s("receipt_id"), scopeField: "dispatch_site", label: "Signed delivery receipts" },
];

export const SOURCE_BY_NAME = Object.fromEntries(SOURCES.map((d) => [d.name, d])) as Record<SourceName, SourceDef>;

/**
 * Vendor-scoped adapter registry. A case may only read the sources registered for its seller.
 * The linen seller has no product database or code repository adapter at all.
 */
export const SELLER_ADAPTERS: Record<string, { sources: SourceName[]; operationalScope: "tenant" | "dispatch_site" }> = {
  Relaydesk: {
    operationalScope: "tenant",
    sources: [
      "stripe.baseline", "erp.customer_master", "erp.invoices", "crm.opportunities", "contracts.index", "contracts.document",
      "provisioning.activations", "product.tickets", "product.lifecycle", "product.billing_outbox", "product.agent_runs",
      "engineering.deployments", "engineering.snapshot", "closure.events", "closure.helpdesk_audit", "closure.connectors",
    ],
  },
  "Tideway Linen": {
    operationalScope: "dispatch_site",
    sources: [
      "stripe.baseline", "erp.customer_master", "erp.invoices", "crm.opportunities", "contracts.index", "contracts.document",
      "procurement.service_orders", "dispatch.site_directory", "dispatch.route_manifests", "dispatch.billing_scans", "dispatch.signed_receipts",
    ],
  },
};
