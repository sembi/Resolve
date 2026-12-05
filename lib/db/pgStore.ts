import { SOURCE_BY_NAME, type SourceName } from "../sources/catalog";
import type { Filter, RawStore } from "../sources/store";
import { q } from "./pool";

/** Postgres-backed raw store over imported source records. Same semantics as FileStore. */
export class PgStore implements RawStore {
  constructor(private allowed?:Set<string>){}
  static async forWorkspace(id:string|null) {
    if(!id)return new PgStore();
    const { CONNECTORS }=await import("../workspaces");
    const ws=(await q<{vendor:keyof typeof CONNECTORS;connections:Record<string,string>}>("SELECT vendor,connections FROM workspaces WHERE id=$1",[id]))[0];
    if(!ws)throw Error("Unknown workspace.");
    const sources=CONNECTORS[ws.vendor].filter(c=>ws.connections[c.key]).flatMap(c=>c.sources);
    return new PgStore(new Set(sources));
  }
  kind = "postgres" as const;
  async rows(source: SourceName, where: Filter = {}) {
    if(this.allowed && !this.allowed.has(source))return [];
    const def = SOURCE_BY_NAME[source];
    const params: unknown[] = [source];
    const conds = ["source=$1"];
    for (const [k, v] of Object.entries(where)) {
      params.push(v);
      conds.push(def.scopeField === k ? `scope_key=$${params.length}` : `data->>'${k.replace(/[^a-z_]/g, "")}'=$${params.length}`);
    }
    const r = await q<{ data: Record<string, unknown> }>(`SELECT data FROM src_rows WHERE ${conds.join(" AND ")} ORDER BY row_key`, params);
    return r.map((x) => x.data);
  }
  async countByScope(source: SourceName) {
    if(this.allowed && !this.allowed.has(source))return {};
    const r = await q<{ scope_key: string; n: string }>("SELECT scope_key, count(*) n FROM src_rows WHERE source=$1 GROUP BY 1", [source]);
    return Object.fromEntries(r.map((x) => [x.scope_key, Number(x.n)]));
  }
}
