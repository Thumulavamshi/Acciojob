import { logger } from './logger.js';

export const PINGER = 'ndr-rescue-pinger';
/**
 * Render's free plan puts a service to sleep after 15 minutes without a visitor,
 * and reminders and calls stop with it. Opening our own public address counts as
 * a visit. It can't wake a service that is already asleep.
 */
export function keepAwake(url: string, everyMs: number): () => void {
  const ping = async () => {
    try { const r = await fetch(`${url}/healthz`, { headers: { 'user-agent': PINGER }, signal: AbortSignal.timeout(30_000) }); if (!r.ok) logger.warn({ status: r.status }, 'keep-awake ping got an error'); }
    catch (e) { logger.warn({ why: (e as Error).name }, 'keep-awake ping failed; trying again at the next one'); }
  };
  const t = setInterval(() => void ping(), everyMs);
  t.unref();
  void ping();
  return () => clearInterval(t);
}
