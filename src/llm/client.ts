import { z } from 'zod';
import type { Config } from '../config.js';
import { logger } from '../lib/logger.js';

export interface LlmUsage { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; latencyMs: number; costInr: number }
export interface LlmResult<T> { value: T; usage: LlmUsage }
/** The caller must mask PII before calling; see safety/pii.ts. Returns undefined on any failure so the agent can fall back to rules. */
export interface LlmClient {
  readonly model: string;
  extract<S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number }): Promise<LlmResult<z.output<S>> | undefined>;
}

/** Any service that speaks the OpenAI chat completions format. */
export interface LlmEndpoint { name: string; baseUrl: string; apiKey: string; model: string; extra?: Record<string, unknown> }

interface Completion { choices?: { finish_reason?: string; message?: { content?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } }

/** One customer message shouldn't wait on a single slow provider when another is free. */
const ATTEMPT_MS = 5_000;
const MAX_REST_MS = 60 * 60_000;

/**
 * Tries each endpoint in order and gives up quietly if none can answer. An
 * endpoint that is out of quota, down or misconfigured rests for a while, so
 * the next customer goes straight to one that works.
 */
export class FailoverLlm implements LlmClient {
  readonly model: string;
  private restUntil = new Map<LlmEndpoint, number>();
  private failures = new Map<LlmEndpoint, number>();

  constructor(private endpoints: LlmEndpoint[], private timeoutMs: number, private inrPerMTok = 0) {
    this.model = endpoints.map((e) => e.model).join(', ');
  }

  async extract<S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number }): Promise<LlmResult<z.output<S>> | undefined> {
    const deadline = Date.now() + this.timeoutMs;
    for (const e of this.endpoints) {
      const left = deadline - Date.now();
      if (left < 500) break;
      if ((this.restUntil.get(e) ?? 0) > Date.now()) continue;
      const r = await this.ask(e, req, Math.min(left, ATTEMPT_MS));
      if (r) return r;
    }
    return undefined;
  }

  private async ask<S extends z.ZodType>(e: LlmEndpoint, req: { system: string; user: string; schema: S; maxTokens?: number }, timeoutMs: number): Promise<LlmResult<z.output<S>> | undefined> {
    const t0 = Date.now();
    const rest = (ms: number, why: string, status?: number) => {
      this.restUntil.set(e, Date.now() + Math.min(ms, MAX_REST_MS));
      this.failures.set(e, 0);
      logger.warn({ provider: e.name, model: e.model, status, why, restSeconds: Math.round(Math.min(ms, MAX_REST_MS) / 1000) }, 'llm endpoint resting');
    };
    try {
      const { $schema: _drop, ...schema } = z.toJSONSchema(req.schema) as Record<string, unknown>;
      const res = await fetch(`${e.baseUrl}/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${e.apiKey}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: e.model, max_completion_tokens: req.maxTokens ?? 1000, ...e.extra,
          messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
          response_format: { type: 'json_schema', json_schema: { name: 'labels', strict: true, schema } },
        }),
      });
      if (!res.ok) {
        // Provider error bodies can echo the prompt, so only the status is logged.
        await res.body?.cancel();
        if (res.status === 429) rest((Number(res.headers.get('retry-after')) || 60) * 1000, 'out of quota', 429);
        else if ([401, 403, 404].includes(res.status)) rest(10 * 60_000, 'key or model refused', res.status);
        else throw new Error(`HTTP ${res.status}`);
        return undefined;
      }
      const body = (await res.json()) as Completion, choice = body.choices?.[0];
      if (choice?.finish_reason !== 'stop') throw new Error(`stopped early: ${choice?.finish_reason}`);
      const value = req.schema.parse(JSON.parse(choice.message?.content ?? ''));
      this.failures.set(e, 0);
      const input = body.usage?.prompt_tokens ?? 0, output = body.usage?.completion_tokens ?? 0, cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      return { value, usage: { model: e.model, inputTokens: input - cached, outputTokens: output, cacheReadTokens: cached, cacheWriteTokens: 0, latencyMs: Date.now() - t0, costInr: ((input + output) / 1e6) * this.inrPerMTok } };
    } catch (err) {
      const n = (this.failures.get(e) ?? 0) + 1;
      this.failures.set(e, n);
      logger.warn({ provider: e.name, model: e.model, kind: err instanceof Error ? err.name : 'unknown', ms: Date.now() - t0 }, 'llm call failed; trying the next option');
      if (n >= 3) rest(30_000, 'repeated failures');
      return undefined;
    }
  }
}

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Groq first: it doesn't retain inputs by default. Gemini's free tier may be read by reviewers, so it is opt-in. */
export function llmFromConfig(c: Config, timeoutMs = c.LLM_TIMEOUT_MS): FailoverLlm | undefined {
  const eps: LlmEndpoint[] = [];
  if (c.GROQ_API_KEY) for (const model of list(c.GROQ_MODELS)) eps.push({ name: 'groq', baseUrl: c.GROQ_BASE_URL, apiKey: c.GROQ_API_KEY, model, ...(model.startsWith('openai/gpt-oss') ? { extra: { reasoning_effort: 'low' } } : {}) });
  if (c.GEMINI_API_KEY) for (const model of list(c.GEMINI_MODELS)) eps.push({ name: 'gemini', baseUrl: c.GEMINI_BASE_URL, apiKey: c.GEMINI_API_KEY, model, extra: { reasoning_effort: 'low' } });
  return c.LLM_ENABLED && eps.length ? new FailoverLlm(eps, timeoutMs, c.LLM_INR_PER_MTOK) : undefined;
}
