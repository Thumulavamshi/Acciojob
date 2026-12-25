import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

/**
 * One SQL dialect, two engines: real Postgres when DATABASE_URL is set, and
 * PGlite (Postgres compiled to WASM) for laptops, tests and single-box demos.
 */
export interface Queryable { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  readonly engine: 'postgres' | 'pglite';
}

const DATE_OID = 1082, BIGINT_OID = 20, NUMERIC_OID = 1700;
const asText = (v: string) => v;

export async function openDb(opts: { url?: string; dataDir?: string; schema?: string }): Promise<Db> {
  if (opts.url) {
    // A DATE is a calendar day; parsing it to a JS Date would shift it by timezone.
    pg.types.setTypeParser(DATE_OID, asText);
    pg.types.setTypeParser(BIGINT_OID, Number);
    pg.types.setTypeParser(NUMERIC_OID, Number);
    // Private network hosts ("db", "dpg-abc-a", "x.railway.internal") usually have no TLS.
    const host = new URL(opts.url).hostname;
    const local = /^(127\.0\.0\.1|[^.]+|.*\.internal)$/.test(host) || /sslmode=disable/.test(opts.url);
    const pool = new pg.Pool({ connectionString: opts.url, max: opts.schema ? 3 : 10, ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}), ssl: local ? undefined : { rejectUnauthorized: !/sslmode=no-verify/.test(opts.url) } });
    pool.on('error', () => { /* idle client dropped; the pool replaces it */ });
    if (opts.schema) await pool.query(`CREATE SCHEMA IF NOT EXISTS ${opts.schema}`);
    const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({ query: async (s, p) => (await c.query(s, p as unknown[])).rows as never });
    return {
      engine: 'postgres', ...wrap(pool),
      async tx(fn) {
        const c = await pool.connect();
        try { await c.query('BEGIN'); const r = await fn(wrap(c)); await c.query('COMMIT'); return r; }
        catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
        finally { c.release(); }
      },
      exec: async (s) => { await pool.query(s); },
      close: () => pool.end(),
    };
  }
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const lite = await PGlite.create({ dataDir: opts.dataDir ? `${opts.dataDir}/pg` : 'memory://', parsers: { [DATE_OID]: asText, [BIGINT_OID]: Number, [NUMERIC_OID]: Number } });
  return {
    engine: 'pglite',
    query: async (s, p) => (await lite.query(s, p as unknown[])).rows as never,
    tx: (fn) => lite.transaction((t) => fn({ query: async (s, p) => (await t.query(s, p as unknown[])).rows as never })) as never,
    exec: async (s) => { await lite.exec(s); },
    close: () => lite.close(),
  };
}

/** Forward-only migrations, applied once each inside a transaction. */
export async function migrate(db: Db, migrations: { id: string; sql: string }[]): Promise<void> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const m of migrations) {
    await db.tx(async (q) => {
      const claimed = await q.query('INSERT INTO schema_migrations(id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id', [m.id]);
      if (!claimed.length) return;
      for (const stmt of m.sql.split(/;\s*(?:\n|$)/)) if (stmt.trim()) await q.query(stmt);
    });
  }
}
