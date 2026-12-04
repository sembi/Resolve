import pg from "pg";

let pool: pg.Pool | undefined;

const dbUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
export function dbConfigured() { return !!dbUrl(); }

export function db(): pg.Pool {
  if (!dbUrl()) throw new Error("DATABASE_URL is not set");
  if (!pool) {
    const url = dbUrl();
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    pool = new pg.Pool({ connectionString: url, max: 3, ssl: local ? undefined : { rejectUnauthorized: false }, idleTimeoutMillis: 10_000 });
  }
  return pool;
}

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query(sql, params);
  return r.rows as T[];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

export async function getState<T>(key: string): Promise<T | undefined> {
  const r = await q<{ value: T }>("SELECT value FROM setup_state WHERE key=$1", [key]);
  return r[0]?.value;
}
export async function setState(key: string, value: unknown) {
  await q("INSERT INTO setup_state(key,value,updated_at) VALUES($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()", [key, JSON.stringify(value)]);
}
export async function audit(caseId: string | null, actor: string, action: string, detail?: unknown) {
  await q("INSERT INTO audit_log(case_id,actor,action,detail) VALUES($1,$2,$3,$4)", [caseId, actor, action, detail ? JSON.stringify(detail) : null]);
}
