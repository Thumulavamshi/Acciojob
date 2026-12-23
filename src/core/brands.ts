import { z } from 'zod';
import type { BrandConfig } from '../agent/types.js';
import type { Queryable } from '../db/client.js';
import { LANGS, type Lang } from '../nlu/language.js';

export const BrandConfigSchema = z.object({
  tone: z.enum(['friendly', 'formal']),
  languages: z.array(z.enum(LANGS as [Lang, ...Lang[]])).min(1),
  allow: z.object({ prepaid: z.boolean(), rto: z.boolean(), address: z.boolean() }),
});
export const DEFAULT_BRAND: BrandConfig = { tone: 'friendly', languages: [...LANGS], allow: { prepaid: true, rto: true, address: true } };
export async function brandConfig(q: Queryable, tenantId: string, brand: string): Promise<BrandConfig> {
  const r = await q.query<{ config: unknown }>('SELECT config FROM brands WHERE tenant_id=$1 AND brand=$2', [tenantId, brand]);
  const p = BrandConfigSchema.safeParse(r[0]?.config);
  return p.success ? p.data : DEFAULT_BRAND;
}
