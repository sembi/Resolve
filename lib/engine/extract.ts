import { containsQuote } from "./text";
import type { Extraction, ExtractorInput, ExtractedId, ExtractedTerm } from "./types";

const ID_PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "entitlement", re: /\bENT-\d+\b/g },
  { kind: "provisioning_schedule", re: /\bSL-\d+\b/g },
  { kind: "site_token", re: /\bP-\d+\b/g },
  { kind: "purchase_order", re: /\b(?:HL|PO)-[A-Z0-9-]*\d\b/g },
];

const TERM_RULES: { topic: string; re: RegExp; summary: string }[] = [
  { topic: "eligibility", re: /resolved autonomously|handed to a customer employee|signed proof of delivery|Empty-cart/i, summary: "Defines which units are billable" },
  { topic: "unit_price", re: /USD\s*\d/, summary: "Unit price" },
  { topic: "counting", re: /distinct|at most once|Additional scans/i, summary: "Counting rule" },
  { topic: "scope", re: /covers|Schedule \d|entitlement/i, summary: "Which account, site or operation the agreement covers" },
];

function sentenceAround(text: string, idx: number) {
  const start = Math.max(text.lastIndexOf(". ", idx) + 2, 0);
  const endDot = text.indexOf(".", idx);
  return text.slice(start === 1 ? 0 : start, endDot === -1 ? text.length : endDot + 1).trim();
}

/** Deterministic fallback used when OpenAI is not configured or fails validation. Always cites verbatim text. */
export async function deterministicExtract(input: ExtractorInput, note?: string): Promise<Extraction> {
  const ids: ExtractedId[] = [];
  const terms: ExtractedTerm[] = [];
  for (const c of input.agreement.clauses) {
    for (const p of ID_PATTERNS) {
      for (const m of c.text.matchAll(p.re)) {
        if (ids.some((i) => i.id === m[0] && i.citation.clause === c.id)) continue;
        ids.push({ id: m[0], kind: p.kind, provenance: "deterministic", citation: { doc_id: input.agreement.document_id, clause: c.id, quote: sentenceAround(c.text, m.index!) } });
      }
    }
    for (const t of TERM_RULES) {
      if (c.id !== "header" && t.re.test(c.text) && !terms.some((x) => x.topic === t.topic && x.citation.clause === c.id))
        terms.push({ topic: t.topic, summary: t.summary, provenance: "deterministic", citation: { doc_id: input.agreement.document_id, clause: c.id, quote: c.text } });
    }
  }
  const q = input.question.toLowerCase();
  const intent = /employee|staff|human|closed/.test(q) ? "disputes_eligibility_human_work" : /empty|pickup/.test(q) ? "disputes_eligibility_empty_pickups" : "general_billing_question";
  return { by: "deterministic", intent, buyer_claim: input.question, ids, terms, rejected: [], notes: note ? [note] : [] };
}

/** Validate any extraction (from OpenAI) against the agreement text: quotes must be verbatim and contain the ID. */
export function validateExtraction(ex: Extraction, input: ExtractorInput): Extraction {
  const rejected = [...ex.rejected];
  const ids = ex.ids.filter((i) => {
    const ok = i.citation.doc_id === input.agreement.document_id && containsQuote(input.agreement.text, i.citation.quote) && i.citation.quote.includes(i.id);
    if (!ok) rejected.push({ item: i.id, reason: "Citation is not verbatim in the executed agreement or does not contain the ID" });
    return ok;
  });
  const terms = ex.terms.filter((t) => {
    const ok = t.citation.doc_id === input.agreement.document_id && containsQuote(input.agreement.text, t.citation.quote);
    if (!ok) rejected.push({ item: `${t.topic} term`, reason: "Quote not found verbatim in the executed agreement" });
    return ok;
  });
  return { ...ex, ids, terms, rejected };
}
