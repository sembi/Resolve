export type Selector = "employee_closed_billed_twice" | "employee_closed" | "autonomous";
export type EvidenceRequest =
  | { kind: "usage_summary" }
  | { kind: "ticket_example"; ticket_id?: string | null; selector?: Selector | null }
  | { kind: "contract_clause"; clause: string }
  | { kind: "invoice_status" }
  | { kind: "account_scope" };

export type Intent = "explain_charge" | "ticket_detail" | "counting_rule" | "invoice_status" | "scope_question" | "other";

export interface Plan {
  by: "openai" | "template";
  model?: string;
  intent: Intent;
  clarifying_question: string | null;
  evidence_requests: EvidenceRequest[];
  error?: string;
}

/** One verified fact the reply may state. `source` is a native record reference (source:key@version). */
/** The AR reconciliation behind a payable amount: what the bill shows, what the records support, and the change state. */
export interface Recon { displayed_minor: number; supported_minor: number; state: "pending" | "applied"; draft: boolean }
export interface Fact { id: string; text: string; source: string; recon?: Recon }

export interface EvidenceResult {
  request: EvidenceRequest;
  ok: boolean;
  activity: string;
  refused?: string;
  facts: Fact[];
  /** Buyer-safe rows shown under the answer (never other tenants, never code). */
  display?: { title: string; rows: Record<string, unknown>[] };
}

export type TurnStatus = "answered" | "clarifying" | "held_identity" | "needs_review" | "fallback";

export interface TurnRecord {
  id: number;
  case_id: string;
  buyer_message_id: number;
  model: string | null;
  by: "openai" | "template";
  status: TurnStatus;
  question: string;
  plan: Plan;
  evidence: EvidenceResult[];
  reply: string;
  checks: { passed: boolean; problems: string[]; cited: string[]; notes: string[] };
  revision: number | null;
  created_at: string;
}
