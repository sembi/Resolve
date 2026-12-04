import OpenAI from "openai";
import { z } from "zod";
import { env } from "./env";
import { deterministicExtract } from "./engine/extract";
import { usd } from "./engine/text";
import type { CaseResult, Extraction, ExtractorInput } from "./engine/types";

export const aiConfigured = () => !!env.openaiKey();
let client: OpenAI | undefined;
export const openai = () => (client ??= new OpenAI({ apiKey: env.openaiKey(), timeout: 25_000, maxRetries: 1 }));

const Citation = z.object({ doc_id: z.string(), clause: z.string(), quote: z.string() });
const ExtractionSchema = z.object({
  intent: z.enum(["disputes_eligibility_human_work", "disputes_eligibility_empty_pickups", "disputes_quantity", "disputes_price", "general_billing_question"]),
  buyer_claim: z.string(),
  candidate_ids: z.array(z.object({ id: z.string(), kind: z.enum(["entitlement", "provisioning_schedule", "site_token", "purchase_order", "agreement", "other"]), citation: Citation })),
  terms: z.array(z.object({ topic: z.enum(["eligibility", "unit_price", "counting", "scope", "amendment"]), summary: z.string(), citation: Citation })),
  missing_evidence: z.array(z.string()),
});

const citationJson = { type: "object", additionalProperties: false, required: ["doc_id", "clause", "quote"], properties: { doc_id: { type: "string" }, clause: { type: "string" }, quote: { type: "string", description: "verbatim text copied from the clause" } } };
const extractionJsonSchema = {
  type: "object", additionalProperties: false, required: ["intent", "buyer_claim", "candidate_ids", "terms", "missing_evidence"],
  properties: {
    intent: { type: "string", enum: ["disputes_eligibility_human_work", "disputes_eligibility_empty_pickups", "disputes_quantity", "disputes_price", "general_billing_question"] },
    buyer_claim: { type: "string" },
    candidate_ids: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "kind", "citation"], properties: { id: { type: "string" }, kind: { type: "string", enum: ["entitlement", "provisioning_schedule", "site_token", "purchase_order", "agreement", "other"] }, citation: citationJson } } },
    terms: { type: "array", items: { type: "object", additionalProperties: false, required: ["topic", "summary", "citation"], properties: { topic: { type: "string", enum: ["eligibility", "unit_price", "counting", "scope", "amendment"] }, summary: { type: "string" }, citation: citationJson } } },
    missing_evidence: { type: "array", items: { type: "string" } },
  },
};

/**
 * OpenAI interprets the buyer's question and extracts terms + candidate IDs with verbatim citations
 * from the executed agreement only. The output is schema-validated here and citation-validated by the engine.
 */
export async function openaiExtract(input: ExtractorInput): Promise<Extraction> {
  if (!aiConfigured()) return deterministicExtract(input, "OPENAI_API_KEY not set; deterministic citation scan used.");
  const model = env.openaiModel();
  const doc = input.agreement.clauses.map((c) => `[${c.id}] ${c.text}`).join("\n");
  const res = await openai().chat.completions.create({
    model,
    messages: [
      { role: "system", content: "You assist an accounts-receivable analyst. Read the buyer's question and the executed agreement. Return the buyer's intent and claim, every identifier in the agreement that scopes the account, site, entitlement, schedule or purchase order (as candidate_ids), and the billing terms relevant to the question. Every citation quote must be copied verbatim from a single clause and must contain the identifier it supports. Use the clause label shown in brackets. Do not compute amounts. Do not invent identifiers." },
      { role: "user", content: `Buyer question:\n${input.question || "(no question yet — analyst review)"}\n\nBill: ${input.invoice.invoice_ref}, ${input.invoice.quantity} units at ${usd(input.invoice.unit_amount_minor)}, status ${input.invoice.status}.\n\nExecuted agreement ${input.agreement.document_id}:\n${doc}` },
    ],
    response_format: { type: "json_schema", json_schema: { name: "dispute_extraction", strict: true, schema: extractionJsonSchema } },
  });
  const content = res.choices[0]?.message?.content;
  const parsed = ExtractionSchema.safeParse(JSON.parse(content ?? "null"));
  if (!parsed.success) throw new Error(`Model output failed schema validation: ${parsed.error.issues[0]?.message}`);
  const d = parsed.data;
  const docId = input.agreement.document_id;
  const fixDoc = <T extends { citation: { doc_id: string } }>(x: T) => ({ ...x, citation: { ...x.citation, doc_id: x.citation.doc_id || docId } });
  return {
    by: "openai", model: res.model ?? model, intent: d.intent, buyer_claim: d.buyer_claim,
    ids: d.candidate_ids.map(fixDoc).map((i) => ({ ...i, provenance: "openai" as const })),
    terms: d.terms.map(fixDoc).map((t) => ({ ...t, provenance: "openai" as const })),
    rejected: [], notes: d.missing_evidence.map((m) => `Model flagged missing evidence: ${m}`),
  };
}

export interface Draft { by: "openai" | "template"; model?: string; subject: string; body: string; cited_clauses: string[]; warnings: string[] }

/** Buyer-safe facts only: the buyer's own bill, clause text and their own usage counts/examples. */
export function buyerFacts(r: CaseResult) {
  const d = r.decision;
  return {
    invoice_ref: r.invoice.invoice_ref, bill_state: r.invoice.status, question: r.question,
    clauses: r.usage?.rule.clauses.map((c) => ({ clause: c.clause, text: c.quote })) ?? [],
    rule: r.usage?.rule.statement, counts: r.usage?.funnel.map((f) => ({ label: f.label, value: f.value })) ?? [],
    original: usd(d.original_minor), corrected: d.corrected_minor != null ? usd(d.corrected_minor) : null,
    adjustment: d.adjustment_minor != null ? usd(Math.abs(d.adjustment_minor)) : null, outcome: d.outcome,
    action: d.outcome === "propose_credit_note" ? "credit note against the original invoice line, pending approval" : d.outcome === "propose_draft_reduction" ? "reduction of the upcoming bill before it is issued, pending approval" : d.outcome,
  };
}

function template(r: CaseResult): Draft {
  const f = buyerFacts(r);
  const d = r.decision;
  if (d.outcome === "identity_hold" || d.outcome === "evidence_hold")
    return { by: "template", subject: `Re: ${f.invoice_ref}`, body: `Thank you for your question about ${f.invoice_ref}. We are confirming which account records your agreement covers before we review the usage. We will not change or collect anything on this basis until that is confirmed, and will reply with the evidence.`, cited_clauses: [], warnings: [] };
  const lines = f.counts.map((c) => `• ${c.label}: ${Math.abs(c.value).toLocaleString()}`).join("\n");
  return {
    by: "template", subject: `Re: ${f.invoice_ref} — review of the charge`, cited_clauses: f.clauses.map((c) => c.clause),
    body: `Thank you for raising this. We reviewed ${f.invoice_ref} against your signed agreement (${f.clauses.map((c) => c.clause).join(", ")}).\n\n${f.rule}\n\n${lines}\n\nThe supported amount is ${f.corrected} versus ${f.original} billed. ${d.adjustment_minor ? `We are applying a ${f.adjustment} ${d.outcome === "propose_credit_note" ? "credit note to the invoice; the original invoice remains visible and the remaining balance will be " + f.corrected : "reduction before the bill is issued; the corrected bill will be " + f.corrected}.` : "No adjustment is needed."}`,
    warnings: [],
  };
}

export async function draftReply(r: CaseResult): Promise<Draft> {
  if (!aiConfigured()) return { ...template(r), warnings: ["OPENAI_API_KEY not set; template reply used."] };
  if (r.decision.outcome === "identity_hold" || r.decision.outcome === "evidence_hold") return template(r);
  const facts = buyerFacts(r);
  try {
    const res = await openai().chat.completions.create({
      model: env.openaiModel(),
      messages: [
        { role: "system", content: "Draft a concise, courteous reply from an AR analyst to a buyer who questioned a usage bill. Use ONLY the facts provided. Quote the relevant clause text. State the counts and the corrected amount exactly as given. Do not promise anything beyond the stated action. Do not mention other customers, internal systems, source code or employees' names." },
        { role: "user", content: JSON.stringify(facts) },
      ],
      response_format: { type: "json_schema", json_schema: { name: "buyer_reply", strict: true, schema: { type: "object", additionalProperties: false, required: ["subject", "body", "cited_clauses"], properties: { subject: { type: "string" }, body: { type: "string" }, cited_clauses: { type: "array", items: { type: "string" } } } } } },
    });
    const p = z.object({ subject: z.string(), body: z.string(), cited_clauses: z.array(z.string()) }).parse(JSON.parse(res.choices[0]?.message?.content ?? "null"));
    const warnings: string[] = [];
    if (facts.corrected && !p.body.includes(facts.corrected)) warnings.push(`Draft does not state the corrected amount ${facts.corrected}; template used instead.`);
    if (/wk_|ACT-|demo-a17|outcome_publisher|quay-live-ie|D-039|Marina/i.test(p.body)) warnings.push("Draft referenced internal or other-customer identifiers; template used instead.");
    if (warnings.length) return { ...template(r), warnings };
    return { by: "openai", model: res.model, ...p, warnings };
  } catch (e) {
    return { ...template(r), warnings: [`OpenAI draft failed: ${(e as Error).message}`] };
  }
}
