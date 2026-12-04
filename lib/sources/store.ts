import { createHash } from "node:crypto";
import { SELLER_ADAPTERS, SOURCE_BY_NAME, type Row, type SourceName } from "./catalog";
import { cachedSource } from "./fileLoader";

export type Filter = Record<string, string>;

/** Raw, unscoped read interface implemented by the file store (tests/dev) and Postgres store (deployed). */
export interface RawStore {
  kind: "files" | "postgres";
  rows(source: SourceName, where?: Filter): Promise<Row[]>;
  /** Counts only (no row data) grouped by the scope field — for internal "outside scope" notes. */
  countByScope(source: SourceName): Promise<Record<string, number>>;
}

export class FileStore implements RawStore {
  kind = "files" as const;
  constructor(private root?: string) {}
  async rows(source: SourceName, where: Filter = {}) {
    return cachedSource(source, this.root).filter((r) => Object.entries(where).every(([k, v]) => String(r[k]) === v));
  }
  async countByScope(source: SourceName) {
    const f = SOURCE_BY_NAME[source].scopeField!;
    const out: Record<string, number> = {};
    for (const r of cachedSource(source, this.root)) out[String(r[f])] = (out[String(r[f])] ?? 0) + 1;
    return out;
  }
}

export class ScopeError extends Error {}

export interface AccessEntry { source: SourceName; filter: Filter; rows: number; scoped: boolean }

/**
 * Vendor-scoped, read-only view used by every investigation. It enforces:
 *  - only the seller's registered adapters can be read;
 *  - tenant/site-scoped operational tables can only be read for a value granted by a verified identity path.
 * Every read is logged into the decision trace.
 */
export class ScopedStore {
  readonly log: AccessEntry[] = [];
  private grants = new Map<string, string>(); // scope value -> link key that authorized it
  constructor(private raw: RawStore, readonly seller: string) {
    if (!SELLER_ADAPTERS[seller]) throw new ScopeError(`No adapters registered for seller ${seller}`);
  }
  grant(value: string, viaLink: string) { this.grants.set(value, viaLink); }
  grantFor(value: string) { return this.grants.get(value); }
  get grantedScopes() { return [...this.grants.entries()].map(([value, via]) => ({ value, via })); }

  async rows(source: SourceName, where: Filter = {}): Promise<Row[]> {
    if (!SELLER_ADAPTERS[this.seller].sources.includes(source))
      throw new ScopeError(`Source ${source} is not registered for seller ${this.seller}`);
    const def = SOURCE_BY_NAME[source];
    if (def.scopeField) {
      const v = where[def.scopeField];
      if (!v || !this.grants.has(v))
        throw new ScopeError(`Read of ${source} requires a verified ${def.scopeField}; none granted for "${v ?? ""}"`);
    }
    const out = await this.raw.rows(source, where);
    this.log.push({ source, filter: where, rows: out.length, scoped: !!def.scopeField });
    return out;
  }

  async countOutsideScope(source: SourceName): Promise<Record<string, number>> {
    if (!SELLER_ADAPTERS[this.seller].sources.includes(source))
      throw new ScopeError(`Source ${source} is not registered for seller ${this.seller}`);
    const counts = await this.raw.countByScope(source);
    for (const k of Object.keys(counts)) if (this.grants.has(k)) delete counts[k];
    this.log.push({ source, filter: { aggregate: "count outside granted scope" }, rows: 0, scoped: true });
    return counts;
  }
}

export function recordVersion(r: Row): string {
  const h = createHash("sha256").update(JSON.stringify(r)).digest("hex");
  return "sha256:" + h.slice(0, 12);
}
