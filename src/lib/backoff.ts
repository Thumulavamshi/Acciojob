/** Exponential backoff with full jitter, so parallel retries don't re-collide. */
export function backoffMs(attempt: number, baseMs = 300, capMs = 8_000, rand = Math.random): number {
  const ceil = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(ceil / 2 + rand() * (ceil / 2));
}
