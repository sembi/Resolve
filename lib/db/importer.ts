import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SOURCES } from "../sources/catalog";
import { loadSourceFromFiles, repoRoot } from "../sources/fileLoader";
import { recordVersion } from "../sources/store";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema";
import { getState, q, setState } from "./pool";

export async function migrate() {
  await q(SCHEMA_SQL);
  await q("INSERT INTO schema_meta(id,version) VALUES(1,$1) ON CONFLICT (id) DO UPDATE SET version=$1, migrated_at=now()", [SCHEMA_VERSION]);
  return { version: SCHEMA_VERSION };
}

export interface ImportCursor { sourceIndex: number; offset: number; done: boolean; imported: Record<string, number>; dataset_version?: string; skipped?: boolean; packaged_version?: string }

let dsv: string | undefined;
/** Version of the packaged source dataset: a hash over every raw source file the importer reads. */
export function datasetVersion(): string {
  if (dsv) return dsv;
  const h = createHash("sha256");
  const files = new Set<string>();
  for (const d of SOURCES) files.add(d.file);
  for (const f of [...files].sort()) { h.update(f); h.update(readFileSync(path.join(/*turbopackIgnore: true*/ repoRoot(), f))); }
  // Agreement documents are referenced from the contracts index.
  for (const r of loadSourceFromFiles(SOURCES.find((d) => d.name === "contracts.document")!)) h.update(String(r.text));
  return (dsv = h.digest("hex").slice(0, 12));
}

const BATCH = 4000;

/** Resumable, bounded import: each call imports at most BATCH rows and persists its cursor. Idempotent (ON CONFLICT DO NOTHING). */
export async function importStep(opts: { force?: boolean } = {}): Promise<ImportCursor & { total: Record<string, number> }> {
  const version = datasetVersion();
  let cur: ImportCursor = (await getState<ImportCursor>("import_cursor")) ?? { sourceIndex: 0, offset: 0, done: false, imported: {}, dataset_version: version };
  const total: Record<string, number> = {};
  // Seed once: the same dataset version is never imported twice. A different version is imported only when explicitly requested.
  if (cur.done && (cur.dataset_version === version || !opts.force)) return { ...cur, skipped: true, total, packaged_version: version };
  if (cur.done && opts.force) { cur = { sourceIndex: 0, offset: 0, done: false, imported: {}, dataset_version: version }; await setState("import_cursor", cur); }
  cur.dataset_version = version;
  const deadline = Date.now() + 8000;
  while (!cur.done && Date.now() < deadline) {
    const def = SOURCES[cur.sourceIndex];
    const all = loadSourceFromFiles(def);
    total[def.name] = all.length;
    const slice = all.slice(cur.offset, cur.offset + BATCH);
    for (let i = 0; i < slice.length; i += 500) {
      const chunk = slice.slice(i, i + 500);
      const params: unknown[] = [];
      const values = chunk.map((r) => {
        params.push(def.name, def.key(r), def.scopeField ? String(r[def.scopeField]) : null, JSON.stringify(r), recordVersion(r));
        const b = params.length - 5;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4}::jsonb,$${b + 5})`;
      });
      if (values.length) await q(`INSERT INTO src_rows(source,row_key,scope_key,data,record_version) VALUES ${values.join(",")} ON CONFLICT (source,row_key) DO UPDATE SET data=EXCLUDED.data, record_version=EXCLUDED.record_version, scope_key=EXCLUDED.scope_key, imported_at=now() WHERE src_rows.record_version <> EXCLUDED.record_version`, params);
    }
    cur.offset += slice.length;
    cur.imported[def.name] = cur.offset;
    if (cur.offset >= all.length) { cur.sourceIndex++; cur.offset = 0; }
    if (cur.sourceIndex >= SOURCES.length) cur.done = true;
    await setState("import_cursor", cur);
  }
  return { ...cur, total };
}

export async function importCounts() {
  return q<{ source: string; n: string }>("SELECT source, count(*) n FROM src_rows GROUP BY 1 ORDER BY 1");
}
