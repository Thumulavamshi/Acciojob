import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { SLOTS, type WriteOp } from './agent/types.js';
import { BrandConfigSchema, DEFAULT_BRAND } from './core/brands.js';
import { Bus } from './core/bus.js';
import { audit, auditAgainstTms } from './core/audit.js';
import { investigate } from './core/investigate.js';
import { ConsoleQueries } from './core/console.js';
import { friday } from './core/friday.js';
import { Conflict, Conversations, NotFound } from './core/conversations.js';
import { Worker } from './core/sync.js';
import { Tenants } from './core/tenants.js';
import { systemClock, type Clock } from './lib/clock.js';
import { safeEqual, Secrets } from './lib/crypto.js';
import { PINGER } from './lib/keepAwake.js';
import { logger } from './lib/logger.js';
import type { LlmClient } from './llm/client.js';
import { TmsError } from './tms/client.js';
import { Lab, labRoutes } from './lab/lab.js';
import { autoCalls, Voice, voiceReady } from './http/voice.js';

export interface AppDeps { cfg: Config; db: Db; llm?: LlmClient | undefined; clock?: Clock; tmsOverrides?: ConstructorParameters<typeof Tenants>[3] }
export interface App { http: FastifyInstance; worker: Worker; convs: Conversations; tenants: Tenants; pilotTenant: string | undefined; webhookPath: string }

const MAX_TEXT = 2000;
const GUEST_MAY = /\/(?:test-ndr|ndrs\/:ndrId\/start|conversations\/:id\/(?:takeover|release|messages|actions)|audit\/tms)$/;
const TextBody = z.object({ text: z.string().max(MAX_TEXT) });

export async function buildApp({ cfg, db, llm, clock = systemClock, tmsOverrides }: AppDeps): Promise<App> {
  const secrets = new Secrets(cfg.APP_SECRET ?? 'dev-only-secret-not-for-production');
  const bus = new Bus();
  const tenants = new Tenants(db, cfg, secrets, tmsOverrides);
  const pilotTenant = cfg.TMS_API_KEY ? await tenants.ensure(cfg.TMS_API_KEY, 'pilot') : undefined;
  const convs = new Conversations(db, cfg, tenants, bus, llm, clock);
  const voice = new Voice({ cfg, convs, db, secrets, clock });
  if (voiceReady(cfg)) convs.callSilent = { allowed: (source) => autoCalls(cfg, source), place: (conv) => voice.place(conv, 'agent') };
  const worker = new Worker(db, cfg, tenants, convs, pilotTenant, clock);
  const views = new ConsoleQueries(db, cfg, pilotTenant);
  const webhookPath = `/webhooks/tms/${secrets.sign('tms-webhook').slice(0, 32)}`;

  const http = Fastify({ logger: false, bodyLimit: 32 * 1024, trustProxy: (_addr, hop) => hop < 1 }); // one proxy in front: X-Forwarded-For beyond it can be forged
  http.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('x-frame-options', 'SAMEORIGIN');
    reply.header('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'");
  });
  http.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
    if (e instanceof ZodError) return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') } });
    if (e instanceof NotFound) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: e.message } });
    if (e instanceof Conflict) return reply.code(409).send({ error: { code: 'CONFLICT', message: e.message } });
    if (e instanceof TmsError) return reply.code(e.status === 401 || e.status === 403 ? 401 : e.retryable ? 503 : 502).send({ error: { code: `TMS_${e.code}`, message: e.message } });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: { code: 'BAD_REQUEST', message: e.message } });
    logger.error({ err: e, route: req.routeOptions?.url }, 'request failed');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  });
  // The webhook contract is thinly documented, so accept a body of any type there and elsewhere treat it as JSON.
  http.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

  // ── health ──
  http.get('/healthz', async (req) => { logger.info({ by: req.headers['user-agent'] === PINGER ? 'pinger' : 'visitor' }, 'GET /healthz'); return { ok: true }; });
  http.get('/readyz', async (_r, reply) => { try { await db.query('SELECT 1'); return { ok: true }; } catch { return reply.code(503).send({ ok: false }); } });

  // ── test hooks ──
  if (cfg.EVAL_HOOKS_ENABLED) {
    http.post('/api/eval/conversations', async (req) => {
      const b = z.object({ awb: z.string().min(1).max(64), tms_api_key: z.string().min(1).max(200) }).parse(req.body);
      const tenantId = await tenants.ensure(b.tms_api_key, 'eval');
      const ndr = await (await tenants.client(tenantId)).findNdr(b.awb, { deadline: Date.now() + cfg.EVAL_WRITE_BUDGET_MS });
      if (!ndr) throw new NotFound(`No NDR for AWB ${b.awb}`);
      await convs.upsertNdr(tenantId, ndr, 'eval');
      const { conv, replies } = await convs.start(tenantId, ndr.ndr_id, 'eval');
      return { conversation_id: conv.id, messages: replies.map((m) => ({ text: m.text })) };
    });
    http.post<{ Params: { id: string } }>('/api/eval/conversations/:id/messages', async (req) => {
      const { text } = TextBody.parse(req.body);
      const { conv } = await convs.load(req.params.id);
      if (conv.channel !== 'eval') throw new NotFound('Conversation not found');
      const r = await convs.receive(conv.id, text, { budgetMs: cfg.EVAL_WRITE_BUDGET_MS });
      return { messages: r.replies.map((m) => ({ text: m.text })) };
    });
  }

  // ── TMS webhook ──
  http.post(webhookPath, async (req, reply) => {
    const awb = findAwb(req.body);
    if (awb && pilotTenant) void worker.onWebhook(awb).catch((e) => logger.warn({ err: e }, 'webhook lookup failed; polling will catch it'));
    return reply.code(202).send({ ok: true });
  });

  // ── customer chat ──
  const byToken = async (token: string) => {
    const c = (await db.query<{ id: string; status: string; brand: string; lang: string }>('SELECT c.id, c.status, c.lang, n.brand FROM conversations c JOIN ndrs n ON n.tenant_id=c.tenant_id AND n.ndr_id=c.ndr_id WHERE c.chat_token=$1', [token]))[0];
    if (!c) throw new NotFound('Chat not found');
    return c;
  };
  const chatMessages = (id: string, after: number) => db.query(`SELECT id, CASE WHEN sender='customer' THEN 'me' ELSE sender END AS sender, text, via, created_at FROM messages WHERE conversation_id=$1 AND id>$2 ORDER BY id`, [id, after]);
  http.get<{ Params: { token: string }; Querystring: { after?: string } }>('/api/chat/:token', async (req) => {
    const c = await byToken(req.params.token);
    return { brand: c.brand, lang: c.lang, status: c.status, messages: await chatMessages(c.id, Number(req.query.after) || 0) };
  });
  http.post<{ Params: { token: string } }>('/api/chat/:token/messages', async (req) => {
    const b = TextBody.extend({ client_id: z.string().max(64) }).parse(req.body);
    const c = await byToken(req.params.token);
    if (!b.text.trim()) return { ok: true };
    const r = await convs.receive(c.id, b.text.trim(), { clientId: b.client_id });
    return { ok: true, status: r.status };
  });
  http.post<{ Params: { token: string } }>('/api/chat/:token/call', async (req) => voice.simulateStart((await byToken(req.params.token)).id));
  http.post<{ Params: { token: string } }>('/api/chat/:token/call/say', async (req) => {
    const b = TextBody.extend({ call: z.string().regex(/^[a-z0-9]{1,16}$/), n: z.number().int().min(1).max(500) }).parse(req.body);
    return voice.simulateTurn((await byToken(req.params.token)).id, b.call, b.text, b.n);
  });
  http.get<{ Params: { token: string } }>('/api/chat/:token/stream', async (req, reply) => {
    const c = await byToken(req.params.token);
    sse(req, reply, (send) => bus.on((ev) => { if (ev.conversationId === c.id) send(ev.kind); }));
  });

  // ── ops console ──
  const COOKIE = 'ndr_ops';
  const session = (req: FastifyRequest): string | undefined => {
    if (!cfg.OPS_PASSWORD) return 'dev';
    const raw = /(?:^|;\s*)ndr_ops=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!raw) return undefined;
    const [who, exp, sig] = decodeURIComponent(raw).split('|');
    return who && exp && sig && safeEqual(sig, secrets.sign(`${who}|${exp}`)) && Number(exp) > Date.now() ? who : undefined;
  };
  const tries = new Map<string, { n: number; until: number }>();
  http.post('/api/ops/login', async (req, reply) => {
    const b = z.object({ name: z.string().trim().min(1).max(40).regex(/^[^|;]+$/), password: z.string().max(200) }).parse(req.body);
    const t = tries.get(req.ip) ?? { n: 0, until: 0 };
    if (t.n >= 8 && t.until > Date.now()) return reply.code(429).send({ error: { code: 'SLOW_DOWN', message: 'Too many attempts. Wait 10 minutes.' } });
    if (cfg.OPS_PASSWORD && !safeEqual(secrets.sign(b.password), secrets.sign(cfg.OPS_PASSWORD))) {
      if (tries.size > 10_000) tries.clear();
      tries.set(req.ip, { n: t.until > Date.now() ? t.n + 1 : 1, until: Date.now() + 600_000 });
      return reply.code(401).send({ error: { code: 'BAD_PASSWORD', message: 'Wrong password' } });
    }
    tries.delete(req.ip);
    const v = `${b.name}|${Date.now() + 12 * 3600_000}`;
    reply.header('set-cookie', `${COOKIE}=${encodeURIComponent(`${v}|${secrets.sign(v)}`)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${req.protocol === 'https' ? '; Secure' : ''}`);
    return { name: b.name };
  });
  // Guests see everything (the console never shows a full phone number) and can work a chat, but can't ring a phone or change settings.
  const GUEST = 'guest:', guestMade = new Map<string, number[]>();
  const isGuest = (who: string | undefined) => !!who?.startsWith(GUEST);
  http.get('/api/ops/guest', async () => ({ enabled: cfg.GUEST_ACCESS && !!cfg.OPS_PASSWORD }));
  http.post('/api/ops/guest', async (req, reply) => {
    if (!cfg.GUEST_ACCESS || !cfg.OPS_PASSWORD) throw new NotFound('Guest access is off');
    const v = `${GUEST}${Math.random().toString(36).slice(2, 6)}|${Date.now() + 12 * 3600_000}`;
    reply.header('set-cookie', `${COOKIE}=${encodeURIComponent(`${v}|${secrets.sign(v)}`)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${req.protocol === 'https' ? '; Secure' : ''}`);
    return { ok: true };
  });
  http.post('/api/ops/logout', async (_r, reply) => reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`).send({ ok: true }));

  await http.register(async (ops) => {
    const who = new WeakMap<FastifyRequest, string>(), guests = new WeakSet<FastifyRequest>();
    ops.addHook('preHandler', async (req, reply) => {
      const s = session(req);
      if (!s) return reply.code(401).send({ error: { code: 'LOGIN', message: 'Please sign in' } });
      // Listed by what a guest may do, so a new route is closed to them until someone decides otherwise.
      if (isGuest(s) && req.method !== 'GET' && !GUEST_MAY.test(req.routeOptions.url ?? '')) return reply.code(403).send({ error: { code: 'GUEST', message: 'Guests can’t do this. Sign in with the desk password.' } });
      who.set(req, isGuest(s) ? 'Guest' : s); if (isGuest(s)) guests.add(req);
    });
    const mine = async (id: string) => { const { conv } = await convs.load(id); if (conv.tenant_id !== pilotTenant || conv.channel !== 'web') throw new NotFound('Conversation not found'); return conv; };
    type Id = { Params: { id: string } };

    ops.get('/me', async (req) => ({ name: who.get(req), guest: guests.has(req), pilotConfigured: !!pilotTenant, llm: llm?.model ?? null, voice: !voiceReady(cfg) || guests.has(req) ? null : cfg.VOICE_TEST_NUMBER ? 'test' : 'live' }));
    ops.get('/conversations', async (req) => {
      const s = z.string().max(80).optional().transform((v) => v?.trim() || undefined);
      const q = z.object({ status: s, reason: s, brand: s, lang: s, q: s, page: z.coerce.number().int().min(1).max(1000).default(1) }).parse(req.query);
      return views.list(q);
    });
    ops.get('/facets', async () => views.facets());
    ops.get('/metrics', async () => views.metrics());
    ops.get('/friday', async () => { if (!pilotTenant) throw new Conflict('Set TMS_API_KEY first'); return friday(db, cfg, pilotTenant, clock.now()); });
    ops.get('/audit', async () => audit(db, pilotTenant ?? ''));
    ops.post('/audit/tms', async () => { if (!pilotTenant) throw new Conflict('Set TMS_API_KEY first'); return auditAgainstTms(db, tenants, pilotTenant); });
    ops.get<Id>('/conversations/:id/investigation', async (req) => { const c = await mine(req.params.id); const r = await investigate(db, tenants, c.tenant_id, c.id); if (!r) throw new NotFound('Nothing has been booked in this conversation'); return r; });
    ops.get('/system', async () => ({ ...worker.status, tmsBudgetLeft: pilotTenant ? (await tenants.client(pilotTenant)).limiter.available() : null, outreach: await worker.outreachMode(), pendingWrites: (await db.query<{ n: number }>(`SELECT count(*) AS n FROM write_ops WHERE status='pending' AND tenant_id=$1`, [pilotTenant ?? '']))[0]!.n }));
    ops.put('/outreach', async (req) => {
      const { mode } = z.object({ mode: z.enum(['auto', 'manual']) }).parse(req.body);
      await db.query(`INSERT INTO kv(key, value) VALUES ('outreach', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [JSON.stringify({ mode, by: who.get(req) })]);
      return { mode };
    });
    ops.get<Id>('/conversations/:id', async (req) => { await mine(req.params.id); const d = await views.detail(req.params.id); if (!d) throw new NotFound('Conversation not found'); await db.query('UPDATE conversations SET unread=0 WHERE id=$1', [req.params.id]); return { ...d, next: await convs.nextStep(req.params.id) }; });
    ops.post<Id>('/conversations/:id/takeover', async (req) => { await mine(req.params.id); await convs.takeover(req.params.id, who.get(req)!); return { ok: true }; });
    ops.post<Id>('/conversations/:id/release', async (req) => { await mine(req.params.id); await convs.release(req.params.id); return { ok: true }; });
    ops.post<Id>('/conversations/:id/messages', async (req) => { await mine(req.params.id); const { text } = TextBody.parse(req.body); if (!text.trim()) throw new Conflict('Write a message first'); return convs.opsSend(req.params.id, text.trim(), who.get(req)!); });
    ops.post<Id>('/conversations/:id/actions', async (req) => {
      await mine(req.params.id);
      const op = z.discriminatedUnion('type', [
        z.object({ type: z.literal('reattempt'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: z.enum(SLOTS), note: z.string().max(200).optional() }),
        z.object({ type: z.literal('address'), address: z.object({ line1: z.string().trim().min(3).max(200), landmark: z.string().trim().max(100), city: z.string().trim().min(2).max(60), pincode: z.string().regex(/^[1-9]\d{5}$/) }) }),
        z.object({ type: z.literal('prepaid') }), z.object({ type: z.literal('rto'), reason: z.string().trim().min(3).max(200) }),
      ]).parse(req.body);
      return convs.opsWrite(req.params.id, JSON.parse(JSON.stringify(op)) as WriteOp, who.get(req)!);
    });
    ops.post<{ Params: { ndrId: string } }>('/ndrs/:ndrId/start', async (req) => { if (!pilotTenant) throw new Conflict('Set TMS_API_KEY first'); const { conv } = await convs.start(pilotTenant, req.params.ndrId, 'web', 'ops'); return { id: conv.id }; });
    ops.post('/test-ndr', async (req) => {
      if (!pilotTenant) throw new Conflict('Set TMS_API_KEY first');
      const b = z.object({ reason_code: z.enum(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']), language: z.enum(['en', 'hi', 'hinglish', 'ta']), customer_name: z.string().trim().min(1).max(60) }).parse(req.body);
      if (guests.has(req)) {
        const now = Date.now(), made = (guestMade.get(req.ip) ?? []).filter((t) => t > now - 600_000);
        if (made.length >= 10) throw new Conflict('Guests can create 10 test NDRs every 10 minutes. Please wait a little.');
        if (guestMade.size > 5_000) guestMade.clear();
        guestMade.set(req.ip, [...made, now]);
      }
      const n = await (await tenants.client(pilotTenant)).createTestNdr(b);
      // A guest's test never rings the owner's phone by itself.
      await convs.upsertNdr(pilotTenant, n, guests.has(req) ? 'guest' : 'test');
      const { conv } = await convs.start(pilotTenant, n.ndr_id, 'web', 'ops');
      await convs.hurryTest(conv.id);
      return { id: conv.id, chat_token: conv.chat_token };
    });
    ops.get('/brands', async () => {
      const saved = await db.query<{ brand: string; config: unknown }>('SELECT brand, config FROM brands WHERE tenant_id=$1', [pilotTenant ?? '']);
      const m = new Map(saved.map((s) => [s.brand, s.config]));
      return (await views.facets()).brands.map((b) => ({ brand: b, config: m.get(b) ?? DEFAULT_BRAND }));
    });
    ops.put<{ Params: { brand: string } }>('/brands/:brand', async (req) => {
      const c = BrandConfigSchema.parse(req.body);
      await db.query('INSERT INTO brands(tenant_id, brand, config) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, brand) DO UPDATE SET config=EXCLUDED.config, updated_at=now()', [pilotTenant ?? '', req.params.brand, JSON.stringify(c)]);
      return c;
    });
    ops.get('/stream', async (req, reply) => sse(req, reply, (send) => bus.on((ev) => send(ev.kind, ev.conversationId))));
    ops.post<Id>('/conversations/:id/call', async (req) => { await voice.place(await mine(req.params.id), 'ops'); return { ok: true }; });
  }, { prefix: '/api/ops' });
  voice.routes(http);

  if (cfg.LAB_ENABLED) {
    const lab = new Lab(cfg, clock);
    labRoutes(http, lab);
    http.addHook('onClose', () => lab.close());
  }

  // ── web app ──
  const web = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(web)) {
    await http.register(fastifyStatic, { root: web, maxAge: '1h' });
    http.setNotFoundHandler((req, reply) => (req.method === 'GET' && !req.url.startsWith('/api/') ? reply.header('cache-control', 'no-cache').sendFile('index.html') : reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No such route' } })));
  }
  return { http, worker, convs, tenants, pilotTenant, webhookPath };
}

function sse(req: FastifyRequest, reply: FastifyReply, subscribe: (send: (kind: string, id?: string) => void) => () => void): void {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  reply.raw.write('retry: 3000\n\n');
  const off = subscribe((kind, id) => reply.raw.write(`data: ${JSON.stringify({ kind, id })}\n\n`));
  const beat = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
  req.raw.on('close', () => { clearInterval(beat); off(); });
}

/** Finds an "awb" anywhere in a webhook body; its exact shape is undocumented. */
export function findAwb(v: unknown, depth = 0): string | undefined {
  if (!v || typeof v !== 'object' || depth > 4) return undefined;
  const awb = (v as { awb?: unknown }).awb;
  if (typeof awb === 'string' && /^[\w-]{3,64}$/.test(awb)) return awb;
  for (const x of Object.values(v)) { const f = findAwb(x, depth + 1); if (f) return f; }
  return undefined;
}
