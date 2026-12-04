import { readFileSync } from "node:fs";
import path from "node:path";
import { parseCsv, parseJsonl } from "./csv";
import { SOURCES, type Row, type SourceDef, type SourceName } from "./catalog";

export function repoRoot(): string {
  return process.env.RESOLVE_ROOT || process.cwd();
}

/** Load all rows for a source straight from the raw fixture files (read-only). */
export function loadSourceFromFiles(def: SourceDef, root = repoRoot()): Row[] {
  const abs = (p: string) => path.join(/*turbopackIgnore: true*/ root, p);
  switch (def.format) {
    case "csv":
      return parseCsv(readFileSync(abs(def.file), "utf8"));
    case "jsonl":
      return parseJsonl(readFileSync(abs(def.file), "utf8"));
    case "markdown-docs": {
      const index = parseCsv(readFileSync(abs(def.file), "utf8"));
      return index.map((r) => ({
        document_id: r.document_id,
        relative_path: r.relative_path,
        text: readFileSync(abs("fixtures/" + r.relative_path), "utf8"),
      }));
    }
    case "text-snapshot":
      return [{ path: def.file.replace(/^fixtures\//, ""), text: readFileSync(abs(def.file), "utf8") }];
  }
}

const cache = new Map<string, Row[]>();
export function cachedSource(name: SourceName, root = repoRoot()): Row[] {
  const k = `${root}::${name}`;
  if (!cache.has(k)) cache.set(k, loadSourceFromFiles(SOURCES.find((d) => d.name === name)!, root));
  return cache.get(k)!;
}
