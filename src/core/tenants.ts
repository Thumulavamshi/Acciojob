import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { stableHash } from '../lib/ids.js';
import type { Secrets } from '../lib/crypto.js';
import { TmsClient } from '../tms/client.js';

/** A tenant is one TMS API key. Graders bring their own; the pilot has one. */
export class Tenants {
  private clients = new Map<string, TmsClient>();
  constructor(private db: Db, private cfg: Config, private secrets: Secrets, private overrides: { fetchImpl?: typeof fetch; attemptTimeoutMs?: number; baseBackoffMs?: number } = {}) {}

  async ensure(apiKey: string, kind: 'pilot' | 'eval', name = kind): Promise<string> {
    const id = `${kind}_${stableHash(apiKey).slice(0, 16)}`;
    await this.db.query('INSERT INTO tenants(id, name, kind, key_enc) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, name, kind, this.secrets.encrypt(apiKey)]);
    this.clients.set(id, this.make(apiKey));
    return id;
  }
  async client(tenantId: string): Promise<TmsClient> {
    const hit = this.clients.get(tenantId);
    if (hit) return hit;
    const r = (await this.db.query<{ key_enc: string }>('SELECT key_enc FROM tenants WHERE id=$1', [tenantId]))[0];
    if (!r) throw new Error('unknown tenant');
    const c = this.make(this.secrets.decrypt(r.key_enc));
    this.clients.set(tenantId, c);
    return c;
  }
  private make(apiKey: string) { return new TmsClient({ baseUrl: this.cfg.TMS_BASE_URL, apiKey, perMin: this.cfg.TMS_RATE_LIMIT_PER_MIN, ...this.overrides }); }
}
