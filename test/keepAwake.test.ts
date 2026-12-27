import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { keepAwake, PINGER } from '../src/lib/keepAwake.js';

it('opens our own address again and again, survives failures, and stops', async () => {
  const seen: string[] = []; let fail = true;
  const s = createServer((q, r) => { seen.push(`${q.url} ${q.headers['user-agent']}`); r.statusCode = fail ? 500 : 200; fail = false; r.end('{}'); }); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const stop = keepAwake(`http://127.0.0.1:${(s.address() as { port: number }).port}`, 30); await new Promise((r) => setTimeout(r, 200)); stop(); const n = seen.length;
  expect(n).toBeGreaterThan(2); expect(new Set(seen)).toEqual(new Set([`/healthz ${PINGER}`])); await new Promise((r) => setTimeout(r, 120)); expect(seen.length).toBeLessThanOrEqual(n + 1);
  s.closeAllConnections(); await new Promise((r) => s.close(r));
  const quiet = keepAwake('http://127.0.0.1:1', 1000); await new Promise((r) => setTimeout(r, 50)); quiet(); // nobody there: no crash
});
