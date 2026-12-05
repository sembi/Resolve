import type { AccessEntry } from "../sources/store";

export type LinkStatus = "proposed" | "verified" | "retracted" | "superseded";

export interface NodeRef { type: string; id: string; label?: string }

export interface LinkVersion {
  version: number;
  status: LinkStatus;
  source: string;
  sourceRecord: string;
  sourceVersion: string;
  effectiveFrom?: string;
  effectiveThrough?: string;
  confirmedBy?: string;
  eventId?: string;
  note: string;
  at: string;
}

export interface Link {
  key: string;
  from: NodeRef;
  to: NodeRef;
  rel: string;
  /** true when a verified version of this link authorizes account-scoped operational reads */
  authorizesScope?: boolean;
  versions: LinkVersion[];
}

export const current = (l: Link) => l.versions[l.versions.length - 1];

export interface Candidate {
  kind: "workspace" | "dispatch_site";
  id: string;
  label: string;
  verdict: "included" | "excluded" | "unresolved";
  reasons: string[];
}

export interface Clause { id: string; text: string }

export interface AgreementInfo {
  document_id: string;
  signed_on: string;
  effective_from: string;
  effective_through: string;
  signature_status: string;
  text: string;
  clauses: Clause[];
}

export interface InvoiceSnapshot {
  origin: "stripe_live" | "fixture_simulated";
  invoice_ref: string;
  seller: string;
  erp_debtor_id: string;
  purchase_order?: string;
  customer_label: string;
  customer_alias: string;
  status: string; // draft | open | paid ...
  kind: "open_invoice" | "reviewable_usage_draft";
  currency: string;
  period_start: string;
  period_end_exclusive: string;
  meter_name: string;
  unit_amount_minor: number;
  quantity: number;
  line_amount_minor: number;
  total_minor: number;
  amount_remaining_minor: number;
  prior_credit_minor: number;
  stripe?: {
    invoice_id: string;
    line_item_id: string;
    customer_id: string;
    number?: string | null;
    hosted_invoice_url?: string | null;
    livemode: boolean;
    sandbox_period_start?: string;
    sandbox_period_end?: string;
  };
}

export interface CaseEvent {
  event_id: string;
  at: string;
  source: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface Citation { doc_id: string; clause: string; quote: string }

export interface ExtractedId { id: string; kind: string; citation: Citation; provenance: "openai" | "deterministic" }
export interface ExtractedTerm { topic: string; summary: string; citation: Citation; provenance: "openai" | "deterministic" }

export interface Extraction {
  by: "openai" | "deterministic";
  model?: string;
  intent: string;
  buyer_claim: string;
  ids: ExtractedId[];
  terms: ExtractedTerm[];
  rejected: { item: string; reason: string }[];
  notes: string[];
  error?: string;
}

export interface ExtractorInput {
  question: string;
  invoice: InvoiceSnapshot;
  agreement: { document_id: string; text: string; clauses: Clause[] };
}
export type Extractor = (input: ExtractorInput) => Promise<Extraction>;

export interface Funnel { label: string; value: number; note?: string }

export interface UsageEvidence {
  rule: { clauses: Citation[]; statement: string };
  funnel: Funnel[];
  billable_units: number;
  examples: { title: string; rows: Record<string, unknown>[]; caption?: string }[];
  mechanism?: { deployment: Record<string, unknown>; snapshot_path: string; snapshot: string; note: string };
  outside_scope?: Record<string, number>;
  overlays_applied: { event_id: string; description: string }[];
  excluded_items?: { id: string; reason: string }[];
}

export interface Decision {
  outcome: "propose_credit_note" | "propose_draft_reduction" | "explain_no_change" | "identity_hold" | "evidence_hold";
  original_minor: number;
  corrected_minor: number | null;
  adjustment_minor: number | null; // negative = reduction
  remaining_after_minor: number | null;
  currency: string;
  unit_amount_minor: number;
  billed_units: number;
  billable_units: number | null;
  rationale: string;
  simulated: boolean;
}

/** A customer match an analyst reviewed in an earlier case; it is revalidated against current sources before any reuse. */
export interface ReviewedFact {
  id: number; seller: string; debtor_id: string; agreement_id: string; agreement_version: string;
  scope_field: string; scope_value: string; scope_label: string | null; effective_from: string | null; effective_through: string | null;
  source_record: string; source_version: string; link_key: string; origin_case: string; reviewer: string;
  status: "active" | "revoked"; revoke_reason?: string | null; created_at?: string;
  workspace_id?: string | null; kind?: "customer_match" | "closure_source"; detail?: Record<string, unknown> | null;
}
export interface MemoryCheck {
  outcome: "reused" | "invalidated" | "revoked" | "none";
  fact_id?: number; origin_case?: string; reviewer?: string;
  checks: { label: string; ok: boolean }[];
  message: string;
}

export interface CaseResult {
  computed_at: string;
  invoice: InvoiceSnapshot;
  question?: string;
  extraction?: Extraction;
  identity: {
    status: "verified" | "hold";
    hold_reason?: string;
    required_action?: string;
    agreement?: { document_id: string; signed_on: string; effective_from: string; effective_through: string };
    links: Link[];
    path: string[];
    scope?: { field: string; value: string; label: string; via: string };
    candidates: Candidate[];
  };
  usage?: UsageEvidence;
  memory?: MemoryCheck;
  decision: Decision;
  access_log: AccessEntry[];
  events_applied: string[];
}
