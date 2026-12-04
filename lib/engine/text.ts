import type { Clause } from "./types";

/** Split an agreement into clauses addressed by "§n" or "Schedule n". Text before the first marker is the header. */
export function splitClauses(text: string): Clause[] {
  const re = /(§\s?\d+\.?|Schedule \d+\.)/g;
  const marks: { id: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) marks.push({ id: m[1].replace(/\.$/, "").replace(/\s/g, m[1].startsWith("Schedule") ? " " : ""), at: m.index });
  const out: Clause[] = [];
  const headEnd = marks[0]?.at ?? text.length;
  out.push({ id: "header", text: text.slice(0, headEnd).trim() });
  marks.forEach((mk, i) => out.push({ id: mk.id, text: text.slice(mk.at, marks[i + 1]?.at ?? text.length).trim() }));
  return out;
}

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const normQuote = (s: string) => s.replace(/\s+/g, " ").trim();

export function containsQuote(haystack: string, quote: string) {
  return normQuote(haystack).includes(normQuote(quote));
}

/** Parse "USD 2.00" / "USD 25" in a clause into integer minor units. */
export function parseUsdMinor(text: string): number | null {
  const m = /USD\s*([\d,]+)(?:\.(\d{1,2}))?/.exec(text);
  if (!m) return null;
  const whole = parseInt(m[1].replace(/,/g, ""), 10);
  const cents = m[2] ? parseInt(m[2].padEnd(2, "0"), 10) : 0;
  return whole * 100 + cents;
}

const GENERIC = new Set(["retail", "stores", "store", "billing", "services", "service", "group", "live", "inc", "ltd", "llc", "the", "and", "hotel", "lodging", "hospitality"]);
export function nameTokens(s: string): string[] {
  return norm(s).split(" ").filter((t) => t.length >= 4 && !GENERIC.has(t));
}
/** Names may only *suggest* candidates: true when a label token prefixes/equals a name token. */
export function nameSuggests(label: string, names: string[]): boolean {
  const lt = norm(label).split(" ").filter((t) => t.length >= 4 && !GENERIC.has(t));
  const nt = names.flatMap(nameTokens);
  return lt.some((a) => nt.some((b) => b === a || b.startsWith(a) || a.startsWith(b)));
}

export const usd = (minor: number) =>
  (minor < 0 ? "-" : "") + "$" + (Math.abs(minor) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const periodCovers = (from: string, through: string, periodStart: string, periodEndExclusive: string) =>
  from.slice(0, 10) <= periodStart.slice(0, 10) && through.slice(0, 10) >= new Date(Date.parse(periodEndExclusive) - 1).toISOString().slice(0, 10);
