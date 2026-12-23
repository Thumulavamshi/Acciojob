import { migrate, openDb, type Db } from '../../src/db/client.js';
import { MIGRATIONS } from '../../src/db/schema.js';
let shared: Promise<Db> | undefined;
/** Set TEST_DATABASE_URL to run on real Postgres (then add --no-file-parallelism: files share the database). One embedded Postgres per test file, wiped between tests: booting it costs over a second. */
export async function freshDb(): Promise<Db> {
  shared ??= (async () => { const url = process.env.TEST_DATABASE_URL;
    const d = await openDb(url ? { url } : {}); await migrate(d, MIGRATIONS); return d; })();
  const db = await shared;
  await db.exec('TRUNCATE tenants, ndrs, conversations, messages, write_ops, timeline, opt_outs, llm_calls, brands, kv RESTART IDENTITY CASCADE');
  return db;
}
