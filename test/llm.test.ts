import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { loadConfig } from '../src/config.js';
import { FailoverLlm, llmFromConfig, type LlmEndpoint } from '../src/llm/client.js';
type Reply = { status?: number; headers?: Record<string, string>; content?: string; finish?: string; hang?: boolean };
let server: Server, url: string, plan: Record<string, Reply>, asked: { model: string; body: any; auth?: string | undefined }[];
beforeEach(async () => {
  plan = {}; asked = [];
  server = createServer(async (q, s) => {
    let raw = ''; for await (const c of q) raw += c; const body = JSON.parse(raw), r = plan[body.model] ?? {};
    asked.push({ model: body.model, body, auth: q.headers.authorization }); if (r.hang) return;
    s.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
    s.end(JSON.stringify(r.status ? { error: {} } : { choices: [{ finish_reason: r.finish ?? 'stop', message: { content: r.content ?? '{"slot":"evening"}' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });
const ep = (model: string): LlmEndpoint => ({ name: model, baseUrl: url, apiKey: `key-${model}`, model });
const req = { system: 's', user: 'u', schema: z.object({ slot: z.enum(['morning', 'evening']).nullable() }) };
const models = () => asked.map((a) => a.model);

it('asks for strict JSON and reads the answer', async () => {
  const r = await new FailoverLlm([ep('a')], 2000, 1000).extract(req);
  expect(r).toMatchObject({ value: { slot: 'evening' }, usage: { model: 'a', inputTokens: 100, costInr: expect.closeTo(0.12) } });
  expect(asked[0]!.auth).toBe('Bearer key-a');
  expect(asked[0]!.body.response_format.json_schema).toMatchObject({ strict: true, schema: { additionalProperties: false, required: ['slot'] } });
});
it('moves on when out of quota, and leaves that provider alone until it resets', async () => {
  plan.a = { status: 429, headers: { 'retry-after': '1' } }; const l = new FailoverLlm([ep('a'), ep('b')], 2000);
  expect((await l.extract(req))!.usage.model).toBe('b'); expect((await l.extract(req))!.usage.model).toBe('b'); expect(models()).toEqual(['a', 'b', 'b']);
  plan.a = {}; await new Promise((r) => setTimeout(r, 1050)); expect((await l.extract(req))!.usage.model).toBe('a');
});
it.each<[string, Reply]>([['a bad key', { status: 401 }], ['a server error', { status: 500 }], ['broken JSON', { content: '{"slot":' }], ['a label outside the schema', { content: '{"slot":"midnight"}' }], ['a cut-off answer', { finish: 'length' }]])('falls through on %s', async (_n, bad) => {
  plan.a = bad; expect((await new FailoverLlm([ep('a'), ep('b')], 2000).extract(req))!.usage.model).toBe('b');
});
it('gives up in time when everything hangs, so rules can answer', async () => {
  plan.a = plan.b = { hang: true }; const t = Date.now(); expect(await new FailoverLlm([ep('a'), ep('b')], 700).extract(req)).toBeUndefined(); expect(Date.now() - t).toBeLessThan(1500);
});
it('builds the chain from settings: Groq first, Gemini only with a key', () => {
  expect(llmFromConfig(loadConfig({}))).toBeUndefined();
  expect(llmFromConfig(loadConfig({ GROQ_API_KEY: 'g' }))!.model).toBe('openai/gpt-oss-120b, openai/gpt-oss-20b');
  expect(llmFromConfig(loadConfig({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'm' }))!.model).toMatch(/^openai.*gemini-3\.5-flash-lite$/);
});
