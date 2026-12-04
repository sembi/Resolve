import type { Fact } from "./types";

/** Identifiers a buyer reply must never contain: internal workspace/activation IDs, other entities, code and deployments. */
const BANNED = /\bwk_[a-z0-9]+|\bACT-\d+|\bENT-\d+|\bPS-\d+|OF-IR-\d+|quay-live-ie|demo-a17|outcome_publisher|\.py\b|\bcommit\b|producer[_ ]version|\bD-0\d\d\b|Marina/i;
const NUM = /\$?\d[\d,]*(?:\.\d+)?/g;
const ID = /\b[A-Z]{2,5}-\d{3,7}\b/g;

const norm = (x: string) => {
  const n = x.replace(/[$,]/g, "");
  return String(Number(n));
};

/** Code checks a composed reply: every number, amount and ID must come from the facts; no internal identifiers. */
export function checkReply(reply: string, facts: Fact[], context: string[] = []) {
  const problems: string[] = [];
  const corpus = [...facts.map((f) => f.text), ...context].join("\n");
  const allowedNums = new Set((corpus.match(NUM) ?? []).map(norm));
  const allowedIds = new Set(corpus.match(ID) ?? []);
  for (const raw of reply.match(NUM) ?? []) {
    const v = norm(raw);
    if (v === "NaN") continue;
    if (!allowedNums.has(v) && !/^[0-3]$/.test(v)) problems.push(`Number ${raw} is not in the verified facts`);
  }
  for (const id of reply.match(ID) ?? []) if (!allowedIds.has(id)) problems.push(`Identifier ${id} is not in the verified facts`);
  const banned = reply.match(BANNED);
  if (banned) problems.push(`Reply contains an internal identifier (${banned[0]})`);
  if (!reply.trim()) problems.push("Empty reply");
  return { passed: problems.length === 0, problems: [...new Set(problems)] };
}
