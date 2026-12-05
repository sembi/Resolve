import type { Fact } from "./types";

/** Identifiers a buyer reply must never contain: internal workspace/activation IDs, other entities, code and deployments. */
const BANNED = /\bwk_[a-z0-9]+|\bACT-\d+|\bENT-\d+|\bPS-\d+|OF-IR-\d+|quay-live-ie|demo-a17|outcome_publisher|\.py\b|\bcommit\b|producer[_ ]version|\bD-0\d\d\b|Marina/i;
const NUM = /\$?\d[\d,]*(?:\.\d+)?/g;
const ID = /\b[A-Z]{2,5}-\d{3,7}\b/g;
/** Words that make a sentence hypothetical or future ("if approved, the balance would be …"). */
const CONDITIONAL = /\b(if|once|would|could|will|when|after|until|pending|waiting|awaiting|proposed|propos\w*|expected|projected|unless)\b/i;
/** Words that mark a sentence as correcting or quoting a claim rather than asserting it. */
const CORRECTING = /\b(not|no|never|isn't|aren't|doesn't|don't|didn't|wasn't|rather|instead|heard|said|mention\w*|ask\w*|claim\w*|suggest\w*|incorrect|wrong|differ\w*|than)\b|n't\b/i;
/** Credit-state verbs: reporting a credit as done. */
const DONE = /\b(issued|posted|applied|approved|credited|processed|refunded|already)\b/i;
/** Cause vocabulary used to check that each count is attributed to the right cause. */
const CAUSES = ["duplicat", "extra", "repeat", "already", "employee", "staff", "human", "agent", "autonom", "distinct", "unique", "eligible", "billable", "signed", "unsigned", "deliver", "scan", "missing", "excluded", "outside"];

/** Sentences that state what the buyer owes, pays, or should be charged. */
const PAYABLE = /\b(pay|pays|paying|owe|owes|owed|owing|due|payable|amount owed|amount to pay|correct amount|right amount|should be (?:charged|billed))\b/i;
/** Words that make a payable sentence about the displayed figure rather than an assertion that it is owed. */
const DISPLAYED = /\b(shows?|showed|shown|draft|original(?:ly)?|before|currently|still|listed|until|was|were)\b/i;
const usdMinor = (minor: number) => String(minor / 100);

const norm = (x: string) => String(Number(x.replace(/[$,]/g, "")));
const sentences = (t: string) => t.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** For each count (not money) in a text, the cause stems in the words that follow it up to the next number or sentence end. */
function countCauses(text: string) {
  const out: { n: string; causes: Set<string> }[] = [];
  for (const s of sentences(text)) {
    const parts = [...s.matchAll(NUM)];
    parts.forEach((m, i) => {
      if (m[0].startsWith("$") || /\.\d/.test(m[0]) || s[m.index! - 1] === "§" || /^[0-3]$/.test(m[0])) return;
      const end = i + 1 < parts.length ? parts[i + 1].index! : s.length;
      const words = s.slice(m.index! + m[0].length, end).toLowerCase().split(/[^a-z-]+/).filter(Boolean).slice(0, 12);
      const causes = new Set(CAUSES.filter((c) => words.some((w) => w.includes(c))));
      out.push({ n: norm(m[0]), causes });
    });
  }
  return out;
}

/**
 * Code checks a composed reply before it is shown:
 * - every number, amount and ID must come from the verified facts; an amount only the buyer stated may appear only
 *   in a sentence that corrects or quotes it;
 * - an amount the facts give only conditionally ("if approved … would be") cannot be stated as due now;
 * - a credit the facts show as pending cannot be described as issued or posted;
 * - each count must be attributed to the same cause the facts give it;
 * - no internal identifiers.
 */
export function checkReply(reply: string, facts: Fact[], context: string[] = []) {
  const problems: string[] = [];
  const factText = facts.map((f) => f.text).join("\n");
  const factNums = new Set((factText.match(NUM) ?? []).map(norm));
  const contextNums = new Set((context.join("\n").match(NUM) ?? []).map(norm));
  const allowedIds = new Set([...(factText.match(ID) ?? []), ...(context.join("\n").match(ID) ?? [])]);

  // Amounts that appear in the facts only inside conditional sentences.
  const unconditional = new Set<string>();
  const conditional = new Set<string>();
  for (const s of sentences(factText)) for (const m of s.match(NUM) ?? []) (CONDITIONAL.test(s) && /\bif\b|\bwould\b|\bonce\b|\bbecomes?\b/i.test(s) ? conditional : unconditional).add(norm(m));
  // A figure stated as a fact anywhere is unconditional; the pending credit amount itself is fine to state.
  const conditionalOnly = new Set([...conditional].filter((n) => !unconditional.has(n)));

  const creditPending = /\b(pending|proposed|waiting for approval|awaiting)\b/i.test(factText);
  const creditDone = /\b(has been|have been|was|were) (posted|issued|applied)\b/i.test(factText);

  for (const s of sentences(reply)) {
    for (const raw of s.match(NUM) ?? []) {
      const v = norm(raw);
      if (v === "NaN") continue;
      if (factNums.has(v)) {
        if (conditionalOnly.has(v) && !CONDITIONAL.test(s)) problems.push(`${raw} is only a projected figure but is stated as current`);
        continue;
      }
      if (/^[0-3]$/.test(v)) continue;
      if (contextNums.has(v)) {
        if (!CORRECTING.test(s)) problems.push(`${raw} was stated by the buyer and is repeated as if verified`);
        continue;
      }
      problems.push(`Number ${raw} is not in the verified facts`);
    }
    if (creditPending && !creditDone && /\bcredit|reduction\b/i.test(s) && DONE.test(s) && !CONDITIONAL.test(s) && !/\b(should|may|might|can|to be)\b/i.test(s) && !/(\bnot\b|n't\b|n’t\b|\byet\b)/i.test(s.replace(/\balready\b/i, ""))) {
      problems.push("Reply describes a pending credit as already done");
    }
  }

  // Payable amounts must agree with the AR reconciliation (displayed vs supported vs applied).
  const recon = facts.find((f) => f.recon)?.recon;
  if (recon && recon.displayed_minor !== recon.supported_minor) {
    const D = usdMinor(recon.displayed_minor), S = usdMinor(recon.supported_minor);
    const has = (s: string, v: string) => (s.match(NUM) ?? []).some((x) => x.startsWith("$") && norm(x) === v);
    const replyHasS = sentences(reply).some((s) => has(s, S));
    for (const s of sentences(reply)) {
      if (recon.state === "applied" && has(s, D) && /\b(shows|currently|now|still|is)\b/i.test(s) && !/\b(before|originally|original|showed|was|previously|used to)\b/i.test(s))
        problems.push(`Describes the pre-${recon.draft ? "correction" : "credit"} amount ${"$"}${Number(D).toLocaleString()} as current`);
      if (!PAYABLE.test(s)) continue;
      const d = has(s, D), sup = has(s, S);
      if (d && !sup && !CORRECTING.test(s)) {
        if (recon.state === "applied" && !/\b(original(?:ly)?|before|was|were|showed)\b/i.test(s)) problems.push(`States ${"$"}${Number(D).toLocaleString()} as payable, but the ${recon.draft ? "draft has been corrected" : "credit has been posted"}; the supported amount is ${"$"}${Number(S).toLocaleString()}`);
        else if (recon.state === "pending" && recon.draft && !DISPLAYED.test(s)) problems.push(`States the draft's ${"$"}${Number(D).toLocaleString()} as the amount to pay; the agreement supports ${"$"}${Number(S).toLocaleString()}`);
        else if (recon.state === "pending" && !replyHasS && !DISPLAYED.test(s)) problems.push(`Gives ${"$"}${Number(D).toLocaleString()} as payable without the supported amount ${"$"}${Number(S).toLocaleString()}`);
      }
      if (sup && !d && recon.state === "pending" && !recon.draft && !CONDITIONAL.test(s) && !/\b(support\w*|agreement|covers?|records?|correct)\b/i.test(s)) problems.push(`States ${"$"}${Number(S).toLocaleString()} as due before the credit has posted`);
    }
  }

  // Count-cause pairs must match the facts.
  const factCounts = countCauses(factText);
  for (const { n, causes } of countCauses(reply)) {
    const own = new Set(factCounts.filter((f) => f.n === n).flatMap((f) => [...f.causes]));
    if (!factCounts.some((f) => f.n === n)) continue;
    for (const c of causes) {
      if (own.has(c)) continue;
      if (factCounts.some((f) => f.n !== n && f.causes.has(c))) { problems.push(`${n} is attributed to a different cause than in the facts`); break; }
    }
  }

  for (const id of reply.match(ID) ?? []) if (!allowedIds.has(id)) problems.push(`Identifier ${id} is not in the verified facts`);
  const banned = reply.match(BANNED);
  if (banned) problems.push(`Reply contains an internal identifier (${banned[0]})`);
  if (/\(?\bfacts? [A-Z]{1,2}\d+\b|\[[A-Z]{1,2}\d+\]/.test(reply)) problems.push("Reply exposes internal fact labels");
  if (!reply.trim()) problems.push("Empty reply");
  return { passed: problems.length === 0, problems: [...new Set(problems)] };
}
