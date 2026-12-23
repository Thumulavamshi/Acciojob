import { migrate, openDb, type Db } from '../../src/db/client.js';
import { MIGRATIONS } from '../../src/db/schema.js';
let shared: Promise<Db> | undefined;
/** One embedded Postgres per test file, wiped between tests: booting it costs over a second. */
export async function freshDb(): Promise<Db> {
  shared ??= (async () => { const d = await openDb({}); await migrate(d, MIGRATIONS); return d; })();
  const db = await shared;
  await db.exec('TRUNCATE tenants, ndrs, conversations, messages, write_ops, timeline, opt_outs, llm_calls, brands, kv RESTART IDENTITY CASCADE');
  return db;
}
