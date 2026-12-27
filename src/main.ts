import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate, openDb } from './db/client.js';
import { MIGRATIONS } from './db/schema.js';
import { keepAwake } from './lib/keepAwake.js';
import { logger } from './lib/logger.js';
import { llmFromConfig } from './llm/client.js';

const cfg = loadConfig();
const db = await openDb({ ...(cfg.DATABASE_URL ? { url: cfg.DATABASE_URL } : {}), dataDir: cfg.DATA_DIR });
await migrate(db, MIGRATIONS);
const llm = llmFromConfig(cfg);
const app = await buildApp({ cfg, db, llm });
await app.http.listen({ port: cfg.PORT, host: cfg.HOST });
app.worker.start();
logger.info({ port: cfg.PORT, db: db.engine, llm: llm?.model ?? 'rules only', evalHooks: cfg.EVAL_HOOKS_ENABLED, pilot: !!app.pilotTenant }, 'ndr rescue is up');
const stopPinging = cfg.NODE_ENV === 'production' && cfg.PUBLIC_BASE_URL && cfg.KEEP_AWAKE_MIN > 0 ? keepAwake(cfg.PUBLIC_BASE_URL, cfg.KEEP_AWAKE_MIN * 60_000) : undefined;

if (cfg.PUBLIC_BASE_URL && app.pilotTenant) {
  void app.tenants.client(app.pilotTenant).then((c) => c.registerWebhook(cfg.PUBLIC_BASE_URL + app.webhookPath)).then(() => logger.info('tms webhook registered'), (e) => logger.warn({ err: e }, 'webhook registration failed; polling covers it'));
}
let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  stopPinging?.();
  // Finish in-flight messages before leaving; pending writes are safe in the outbox.
  setTimeout(() => process.exit(1), 25_000).unref();
  app.http.server.closeIdleConnections();
  await app.worker.stop();
  await Promise.race([app.http.close(), new Promise((r) => setTimeout(r, 10_000))]);
  await db.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
