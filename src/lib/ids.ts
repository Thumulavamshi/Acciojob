import { createHash, randomBytes } from 'node:crypto';
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${randomBytes(6).toString('hex')}`;
/** Stable hash of a JSON value; object key order does not matter. */
export function stableHash(value: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v as object).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)]))
      : v;
  return createHash('sha256').update(JSON.stringify(canon(value))).digest('hex').slice(0, 32);
}
