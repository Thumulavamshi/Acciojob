import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { logger } from '../lib/logger.js';

export interface LlmUsage { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; latencyMs: number; costInr: number }
export interface LlmResult<T> { value: T; usage: LlmUsage }
/** The caller must mask PII before calling; see safety/pii.ts. Returns undefined on any failure so the agent can fall back to rules. */
export interface LlmClient {
  readonly model: string;
  extract<S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number }): Promise<LlmResult<z.output<S>> | undefined>;
}

/** USD per million tokens [input, output, cache read]; writes bill at 1.25x input. */
const PRICES: Record<string, [number, number, number]> = {
  'claude-opus-5-6': [4, 20, 0.2], 'claude-sonnet-5-6': [2, 10, 0.1], 'claude-haiku-5-5': [0.1, 0.5, 0.01],
};
export const USD_INR = Number(process.env.USD_INR ?? 88);

export function costInr(model: string, u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  const [i, o, r] = PRICES[model] ?? PRICES['claude-opus-5-6']!;
  return ((u.input * i + u.output * o + u.cacheRead * r + u.cacheWrite * i * 1.25) / 1e6) * USD_INR;
}

export class ClaudeClient implements LlmClient {
  private client: Anthropic;
  private failures = 0;
  private openUntil = 0;

  constructor(apiKey: string, readonly model: string, private timeoutMs: number) {
    this.client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 });
  }

  async extract<S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number }) {
    // Circuit breaker: during an outage customers shouldn't each wait out a timeout.
    if (Date.now() < this.openUntil) return undefined;
    const t0 = Date.now();
    try {
      const res = await this.client.messages.parse({
        model: this.model,
        max_tokens: req.maxTokens ?? 4000,
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: req.user }],
        output_config: { effort: 'low', format: zodOutputFormat(req.schema) },
      });
      if (res.stop_reason !== 'end_turn' || res.parsed_output == null) throw new Error(`no usable output: ${res.stop_reason}`);
      this.failures = 0;
      const u = res.usage;
      const t = { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
      return {
        value: res.parsed_output as z.output<S>,
        usage: { model: this.model, inputTokens: t.input, outputTokens: t.output, cacheReadTokens: t.cacheRead, cacheWriteTokens: t.cacheWrite, latencyMs: Date.now() - t0, costInr: costInr(this.model, t) },
      };
    } catch (e) {
      if (++this.failures >= 4) { this.openUntil = Date.now() + 30_000; this.failures = 0; }
      logger.warn({ kind: e instanceof Error ? e.name : 'unknown', status: e instanceof Anthropic.APIError ? e.status : undefined, ms: Date.now() - t0 }, 'llm extract failed; falling back to rules');
      return undefined;
    }
  }
}
