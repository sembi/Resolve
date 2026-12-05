import portalRecords from "../fixtures/collections/portal.json";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { audit, q } from "./db/pool";
import { PgStore } from "./db/pgStore";
import { ScopedStore } from "./sources/store";
import { fixtureInvoice } from "./engine/run";
import { deterministicExtract } from "./engine/extract";
import { resolveCommercialChain, resolveTenant } from "./engine/identity";
import { caseEvents, seedWorkspaceCase } from "./cases";
import { parseJsonl } from "./sources/csv";
import { repoRoot } from "./sources/fileLoader";
import { VENDORS, type Judge, type Vendor } from "./judges";

export const STEPS = ["connect", "collect", "buyer", "ar", "graph", "learn", "compare"] as const;
export type Step = (typeof STEPS)[number];
export const isStep = (s: unknown): s is Step => STEPS.includes(s as Step);

export interface Workspace { id: string; judge_id: string; vendor: Vendor; connections: Record<string, string>; last_step: Step; experiment: Record<string, unknown>; created_at: string }

/** Returning AR staff start with the active collection queue. New workspaces connect sources first. */
export function workspaceHome(ws:Workspace):Step {
  return Object.keys(ws.connections).length || ws.last_step==="collect" ? "collect" : "connect";
}

/** Get or create the judge's private workspace for one vendor, with its own copy of that vendor's showcase thread. */
export async function ensureWorkspace(judge: Judge, vendor: Vendor): Promise<{ ws: Workspace; caseId: string }> {
  await q("INSERT INTO workspaces(id,judge_id,vendor) VALUES($1,$2,$3) ON CONFLICT (judge_id,vendor) DO NOTHING", [`ws_${randomBytes(8).toString("hex")}`, judge.id, vendor]);
  const ws = (await q<Workspace>("SELECT * FROM workspaces WHERE judge_id=$1 AND vendor=$2", [judge.id, vendor]))[0];
  const v = VENDORS[vendor];
  const caseId = await seedWorkspaceCase(ws.id, vendor === "relaydesk"
    ? { ref: v.invoice_ref, seller: v.seller, mode: "live", label: `Relaydesk · North Quay UK Billing · ${v.invoice_ref}` }
    : { ref: v.invoice_ref, seller: v.seller, mode: "simulation", label: `Tideway Linen · Harborlight · ${v.invoice_ref} (simulated upcoming bill)` });
  await q("UPDATE judges SET last_vendor=$2 WHERE id=$1", [judge.id, vendor]);
  return { ws, caseId };
}

export async function setStep(wsId: string, step: Step) {
  await q("UPDATE workspaces SET last_step=$2 WHERE id=$1", [wsId, step]);
}

export async function primaryCase(wsId: string) {
  return (await q<{ id: string; token: string; mode: string; status: string; stripe_binding: unknown }>(
    "SELECT c.id, c.mode, c.status, c.stripe_binding, (SELECT token FROM buyer_links b WHERE b.case_id=c.id LIMIT 1) token FROM cases c WHERE c.workspace_id=$1 AND c.kind='thread' AND c.thread_role='primary' AND c.archived_at IS NULL ORDER BY c.created_at LIMIT 1", [wsId]))[0];
}

// ---------------- Simulated source connectors ----------------
type SrcRow = { source: string; row_key: string; data: Record<string, unknown>; record_version: string };
export interface ConnectorExample { title: string; subtitle: string; source: string; row_key: string; record: unknown }
export interface Connector { key: string; label: string; system: string; description: string; sources: string[]; examples: () => Promise<ConnectorExample[]>; counts?: () => Promise<{ label: string; n: number }[]> }

const one = async (source: string, key: string) => (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source=$1 AND row_key=$2", [source, key]))[0];
const count = async (source: string, where = "true", params: unknown[] = []) => Number((await q<{ n: string }>(`SELECT count(*) n FROM src_rows WHERE source=$1 AND ${where}`, [source, ...params]))[0]?.n ?? 0);

/** Fixture inquiries for one seller, read from the packaged input files (examples only; never delivered to a case by this view). */
function fixtureInquiries(seller: string) {
  const files = seller === "Relaydesk" ? ["NQ", "BB", "FC", "HC", "JM", "LM", "SP"] : ["GP"];
  return files.flatMap((f) => {
    try { return parseJsonl(readFileSync(path.join(/*turbopackIgnore: true*/ repoRoot(), `fixtures/inputs/${f}.jsonl`), "utf8")).map((e) => ({ file: `fixtures/inputs/${f}.jsonl`, e: e as Record<string, any> })); }
    catch { return []; }
  }).filter((x) => x.e.type === "customer_message");
}

const inbox = (seller: string, ref: string): Connector => ({
  key: "inbox", label: "Slack & email", system: "Messaging", sources: ["fixtures/inputs"],
  description: "Billing questions from buyers. In this demo they are sample fixture messages, shown as they would arrive by email.",
  counts: async () => [{ label: "sample inquiries", n: fixtureInquiries(seller).length }],
  examples: async () => fixtureInquiries(seller).filter((x) => x.e.payload?.invoice_ref === ref).slice(0, 1).map((x) => ({
    title: String(x.e.payload.subject ?? "Billing inquiry"), subtitle: `Email (simulated) · from the ${x.e.source === "buyer_invoice_view" ? "buyer's AP team via invoice view" : x.e.source} · ${ref}`,
    source: x.file, row_key: String(x.e.event_id), record: { channel: "email (simulated)", original_source: x.e.source, at: x.e.at, invoice_ref: x.e.payload.invoice_ref, subject: x.e.payload.subject, body: x.e.payload.body },
  })),
});

function messaging(seller:string,ref:string):Connector[]{
  return (["slack","gmail","outlook"] as const).map(key=>{
    const label={slack:"Slack",gmail:"Gmail",outlook:"Outlook"}[key];
    const channel=key==="slack"?"Slack":"Email";
    const messages=seller==="Relaydesk"?portalRecords.incoming.filter(m=>m.channel===channel):[];
    const base=inbox(seller,ref);
    return {...base,key,label,description:key==="slack"?"Match shared-channel questions to the right customer and invoice.":"Read buyer correspondence and payment promises from a sample mailbox.",
      counts:async()=>[{label:"sample messages",n:messages.length || (key==="slack"?0:fixtureInquiries(seller).length)}],
      examples:async()=>messages.length?messages.map(m=>({title:m.body,subtitle:label+" · "+m.period,source:label,row_key:m.id,record:m})):key==="slack"?[]:base.examples()};
  });
}
const RELAYDESK: Connector[] = [
  ...messaging("Relaydesk", "INV-NQ-11"),
  {key:"portal",label:"Buyer AP portal",system:"Supplier portal",sources:[],description:"Sample supplier-side receipt checks, approval statuses and disputes scoped to a buyer account.",
    counts:async()=>[{label:"receipt lookups",n:portalRecords.checks.length}],
    examples:async()=>portalRecords.checks.map(r=>({title:r.invoice, subtitle:"Successful lookup · no receipt found",source:"Buyer AP portal",row_key:r.id,record:r}))},
  { key: "stripe", label: "Stripe Billing", system: "Billing", sources: ["stripe.baseline"], description: "Invoice events, customers and ERP metadata, subscription prices, meter totals, credits, retry dates, payment allocations and available customer cash. Inspect the bound sandbox invoice from Collections.",
    counts: async () => [{ label: "invoices", n: await count("stripe.baseline", "data->>'meter_name'='ticket_outcome'") }],
    examples: async () => { const r = await one("stripe.baseline", "INV-NQ-11"); return r ? [{ title: `${r.data.display_label} · ${r.row_key}`, subtitle: `${Number(r.data.quantity).toLocaleString()} recorded events × $${(Number(r.data.unit_amount_minor) / 100).toFixed(2)} · ${r.data.status}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "erp", label: "NetSuite", system: "ERP", sources: ["erp.customer_master", "erp.invoices","erp.purchase_orders","erp.cash_receipts"], description: "Debtors, bill-to names and posted open items.",
    counts: async () => [{ label: "debtors", n: await count("erp.customer_master", "data->>'seller'='Relaydesk'") }, { label: "open items", n: await count("erp.invoices") }],
    examples: async () => { const r = await one("erp.customer_master", "AR-1844"); return r ? [{ title: String(r.data.bill_to_name), subtitle: `Debtor ${r.row_key} · agreement ${r.data.signed_agreement}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "crm", label: "Salesforce", system: "CRM", sources: ["crm.opportunities"], description: "Sales accounts and the executed order form each one closed.",
    counts: async () => [{ label: "accounts", n: await count("crm.opportunities", "row_key LIKE 'SF-%'") }],
    examples: async () => { const r = await one("crm.opportunities", "SF-4472"); return r ? [{ title: String(r.data.account_label), subtitle: `Sales account ${r.row_key} · linked to ${r.data.executed_order_form}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "contract", label: "Signed contracts & provisioning", system: "Contracts", sources: ["contracts.index", "contracts.document", "provisioning.activations"], description: "Executed agreements and the workspaces each entitlement provisions.",
    counts: async () => [{ label: "agreements", n: await count("contracts.index", "data->>'relative_path' NOT LIKE '%LIN-%'") }, { label: "activations", n: await count("provisioning.activations") }],
    examples: async () => {
      const d = await one("contracts.document", "OF-NQ"); const a = await one("provisioning.activations", "ACT-801");
      const text = String(d?.data.text ?? "");
      const clauses = text.split("\n").filter((l) => /^§[23]\./.test(l.trim()));
      return [
        ...(d ? [{ title: "OF-NQ · executed order form", subtitle: "§2 counts each distinct ticket once · §3 bills only autonomous resolutions", source: d.source, row_key: d.row_key, record: { document_id: "OF-NQ", clauses } }] : []),
        ...(a ? [{ title: `${a.row_key} · ${a.data.workspace_label}`, subtitle: `Entitlement ${a.data.entitlement} → workspace ${a.data.tenant_id} (${a.data.environment})`, source: a.source, row_key: a.row_key, record: a.data }] : []),
      ];
    } },
  { key: "product", label: "Product database", system: "Product DB", sources: ["product.tickets", "product.lifecycle", "product.billing_outbox", "product.agent_runs", "closure.events"], description: "Tickets, their closure history and the billing events emitted for them. Usage is read only for a verified workspace.",
    counts: async () => [{ label: "tickets", n: await count("product.tickets") }, { label: "lifecycle rows", n: await count("product.lifecycle") }, { label: "billing events", n: await count("product.billing_outbox") }],
    examples: async () => {
      const life = await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='product.lifecycle' AND scope_key='wk_7f31' AND data->>'ticket_id'='NQ-04801' ORDER BY data->>'occurred_at'");
      const out = await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='product.billing_outbox' AND scope_key='wk_7f31' AND data->>'ticket_id'='NQ-04801' ORDER BY data->>'occurred_at'");
      return [{ title: "quay-live (wk_7f31) · ticket NQ-04801", subtitle: `${life.length} closure-history rows · ${out.length} billing events`, source: "product.lifecycle + product.billing_outbox", row_key: "NQ-04801",
        record: { lifecycle: life.map((r) => ({ at: r.data.occurred_at, action: r.data.action, actor_kind: r.data.actor_kind })), billing_events: out.map((r) => ({ emission_id: r.data.emission_id, at: r.data.occurred_at, units: r.data.units, producer_version: r.data.producer_version })) } }];
    } },
  { key: "helpdesk", label: "Help-desk audit", system: "Help desk", sources: ["closure.helpdesk_audit", "closure.connectors"], description: "The original help-desk audit trail and the connector that mirrors closures into Relaydesk. Used by the Learn step.",
    counts: async () => [{ label: "audit rows", n: await count("closure.helpdesk_audit") }, { label: "connector versions", n: await count("closure.connectors") }],
    examples: async () => {
      const c = await one("closure.connectors", "closure-sync@v1");
      return c ? [{ title: "closure-sync v1 connector", subtitle: String(c.data.behaviour), source: c.source, row_key: c.row_key, record: c.data }] : [];
    } },
  { key: "github", label: "GitHub", system: "Code", sources: ["engineering.deployments", "engineering.snapshot"], description: "The deployed meter snapshot. Read only when investigating why events were emitted.",
    counts: async () => [{ label: "deployments", n: await count("engineering.deployments") }, { label: "source snapshots", n: await count("engineering.snapshot") }],
    examples: async () => { const r = (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='engineering.deployments' LIMIT 1"))[0]; return r ? [{ title: `${r.data.service} · ${r.data.version}`, subtitle: `Deployed ${String(r.data.deployed_at).slice(0, 10)} · read-only snapshot available for the investigation`, source: r.source, row_key: r.row_key, record: { service: r.data.service, version: r.data.version, deployed_at: r.data.deployed_at, environment: r.data.environment } }] : []; } },
];

const TIDEWAY: Connector[] = [
  ...messaging("Tideway Linen", "LIN-884"),
  { key: "stripe", label: "Stripe Billing", system: "Billing", sources: ["stripe.baseline"], description: "Upcoming bills built from billing scans.",
    counts: async () => [{ label: "bills", n: await count("stripe.baseline", "data->>'meter_name'='linen_cart_scan'") }],
    examples: async () => { const r = await one("stripe.baseline", "LIN-884"); return r ? [{ title: `Upcoming bill ${r.row_key}`, subtitle: `${r.data.quantity} billing scans × $${(Number(r.data.unit_amount_minor) / 100).toFixed(2)} · ${r.data.status}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "customer", label: "NetSuite & purchase orders", system: "ERP / procurement", sources: ["erp.customer_master","erp.invoices","erp.purchase_orders", "procurement.service_orders"], description: "Hotel operators, their purchase orders and the site each PO covers.",
    counts: async () => [{ label: "service orders", n: await count("procurement.service_orders") }],
    examples: async () => { const r = await one("procurement.service_orders", "HL-802"); return r ? [{ title: `PO ${r.row_key} · ${r.data.operator}`, subtitle: `Agreement ${r.data.agreement} schedule ${r.data.schedule} · site ${r.data.site_token}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "contract", label: "Service agreement", system: "Contracts", sources: ["contracts.index", "contracts.document"], description: "The signed linen service agreement and its schedules.",
    counts: async () => [{ label: "agreements", n: await count("contracts.index", "data->>'relative_path' LIKE '%LIN-%'") }],
    examples: async () => { const d = await one("contracts.document", "MSA-208"); return d ? [{ title: "MSA-208 · service agreement", subtitle: "Bills signed clean-cart deliveries per site schedule", source: d.source, row_key: d.row_key, record: { document_id: "MSA-208", excerpt: String(d.data.text ?? "").split("\n").filter((l) => /^§/.test(l.trim())).slice(0, 6) } }] : []; } },
  { key: "dispatch", label: "Dispatch", system: "Dispatch", sources: ["dispatch.site_directory", "dispatch.route_manifests"], description: "Dispatch sites and route manifests.",
    counts: async () => [{ label: "sites", n: await count("dispatch.site_directory") }, { label: "manifest rows", n: await count("dispatch.route_manifests") }],
    examples: async () => { const r = await one("dispatch.site_directory", "D-038"); return r ? [{ title: `${r.data.route_label} (${r.row_key})`, subtitle: `Billable site token ${r.data.billable_site_token}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "scans", label: "Billing scans", system: "Dispatch", sources: ["dispatch.billing_scans"], description: "Every cart scan that the bill counted.",
    counts: async () => [{ label: "scans", n: await count("dispatch.billing_scans") }],
    examples: async () => { const r = (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='dispatch.billing_scans' AND scope_key='D-038' ORDER BY row_key LIMIT 1"))[0]; return r ? [{ title: `Scan ${r.row_key}`, subtitle: `Site ${r.data.dispatch_site} · ${r.data.delivery_ref ?? ""}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
  { key: "receipts", label: "Signed deliveries", system: "Dispatch", sources: ["dispatch.signed_receipts"], description: "Signed delivery receipts from the hotel's dock.",
    counts: async () => [{ label: "receipts", n: await count("dispatch.signed_receipts") }],
    examples: async () => { const r = (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='dispatch.signed_receipts' AND scope_key='D-038' ORDER BY row_key LIMIT 1"))[0]; return r ? [{ title: `Receipt ${r.row_key}`, subtitle: `Site ${r.data.dispatch_site} · ${r.data.delivery_ref ?? ""}`, source: r.source, row_key: r.row_key, record: r.data }] : []; } },
];

export const CONNECTORS: Record<Vendor, Connector[]> = { relaydesk: RELAYDESK, tideway: TIDEWAY };

export async function connect(ws: Workspace, keys: string[], actor: string) {
  const valid = CONNECTORS[ws.vendor].map((c) => c.key);
  const add = keys.filter((k) => valid.includes(k));
  if (!add.length) throw new Error("Unknown source");
  const patch = Object.fromEntries(add.map((k) => [k, ws.connections[k] ?? new Date().toISOString()]));
  await q("UPDATE workspaces SET connections = connections || $2::jsonb WHERE id=$1", [ws.id, JSON.stringify(patch)]);
  await audit(null, actor, "connect_sources", { workspace_id: ws.id, sources: add });
  return { ...ws.connections, ...patch };
}

/** The names each system uses for the same customer, derived from the records (no prefabricated identity map). */
export async function linkedNames(vendor: Vendor, caseId?: string, ws?:Workspace) {
  if (vendor === "relaydesk") {
    const inv = await one("stripe.baseline", "INV-NQ-11");
    const debtor = String((inv?.data.metadata as Record<string, unknown> | undefined)?.erp_debtor_id ?? "");
    const erp = await one("erp.customer_master", debtor);
    const agreement = String(erp?.data.signed_agreement ?? "");
    const crm = ws && !ws.connections.crm ? undefined : (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='crm.opportunities' AND data->>'executed_order_form'=$1", [agreement]))[0];
    const raw = ws?await PgStore.forWorkspace(ws.id):new PgStore();
    const invoice = await fixtureInvoice(raw, "INV-NQ-11");
    const store = new ScopedStore(raw,invoice.seller);
    const now = new Date().toISOString();
    const chain = await resolveCommercialChain(store,invoice,now);
    let act: SrcRow | undefined;
    if (chain.agreement) {
      const extraction = await deterministicExtract({question:"",invoice,agreement:chain.agreement});
      const identity = await resolveTenant(store,invoice,chain,extraction,caseId ? await caseEvents(caseId) : [],now);
      if (identity.status === "verified" && identity.scope) {
        const link = identity.links.find(l => l.key === identity.scope?.via);
        const key = link?.key.replace(/^activation:/,"");
        if (key) act = await one("provisioning.activations", key);
      }
    }
    return {
      agreement,
      names: [
        inv && { system: "Stripe", name: String(inv.data.display_label), source: inv.source, row_key: inv.row_key },
        erp && { system: "ERP", name: String(erp.data.bill_to_name), source: erp.source, row_key: erp.row_key },
        crm && { system: "CRM", name: String(crm.data.account_label), source: crm.source, row_key: crm.row_key },
      ].filter(Boolean) as { system: string; name: string; source: string; row_key: string }[],
      covers: act ? { name: String(act.data.workspace_label), detail: `${act.row_key} · ${act.data.tenant_id}`, source: act.source, row_key: act.row_key } : null,
    };
  }
  const inv = await one("stripe.baseline", "LIN-884");
  const md = (inv?.data.metadata ?? {}) as Record<string, unknown>;
  const po = await one("procurement.service_orders", String(md.purchase_order ?? ""));
  const erp = await one("erp.customer_master", String(md.erp_debtor_id ?? ""));
  const site = po ? (await q<SrcRow>("SELECT source,row_key,data,record_version FROM src_rows WHERE source='dispatch.site_directory' AND data->>'billable_site_token'=$1", [String(po.data.site_token)]))[0] : undefined;
  return {
    agreement: String(po?.data.agreement ?? ""),
    names: [
      inv && { system: "Stripe", name: String(inv.data.display_label ?? inv.row_key), source: inv.source, row_key: inv.row_key },
      erp && { system: "ERP", name: String(erp.data.bill_to_name), source: erp.source, row_key: erp.row_key },
      po && { system: "Procurement", name: `PO ${po.row_key} · ${po.data.operator}`, source: po.source, row_key: po.row_key },
    ].filter(Boolean) as { system: string; name: string; source: string; row_key: string }[],
    covers: site ? { name: String(site.data.route_label), detail: `${site.row_key} · site ${site.data.billable_site_token}`, source: site.source, row_key: site.row_key } : null,
  };
}

/** One raw source record (for "open its own source record"). Only sources a connected connector exposes. */
export async function sourceRecord(ws: Workspace, source: string, rowKey: string) {
  const allowed = CONNECTORS[ws.vendor].filter((c) => ws.connections[c.key]).flatMap((c) => c.sources);
  if (!allowed.includes(source)) throw new Error("Connect this source first");
  if (source.startsWith("product.")) throw new Error("Product records are read only through a verified workspace in the investigation");
  // This drawer exposes only the source keys used by this vendor’s verified
  // overview. The investigation has its own evidence-scoped record readers.
  const match = await linkedNames(ws.vendor, (await primaryCase(ws.id))?.id,ws);
  const visible = [...match.names, ...(match.covers ? [match.covers] : [])];
  if (!visible.some(r => r.source === source && r.row_key === rowKey)) throw new Error("Record is outside this workspace’s customer match.");
  return one(source, rowKey);
}
