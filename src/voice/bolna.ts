import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { stableHash } from '../lib/ids.js';
import { KeyedMutex } from '../lib/keyedMutex.js';
import { logger } from '../lib/logger.js';

/**
 * Bolna rings the phone, turns speech into text and reads our reply aloud. It
 * is set up with our own server as its "custom LLM", so no model writes a word
 * the customer hears. The app creates what it needs on Bolna by itself: one
 * model entry and one agent per spoken language.
 */
export type Spoken = 'en' | 'hi' | 'ta';
export class BolnaError extends Error { constructor(message: string, readonly status: number) { super(message); } }

/** No third-party model is asked when to hang up: a short silence after our goodbye ends the call. */
const agentBody = (l: Spoken, model: string, base: string, statusUrl: string) => ({
  agent_config: {
    agent_name: `NDR Rescue (${l})`, agent_type: 'other', agent_welcome_message: '{{opening}}', webhook_url: statusUrl,
    tasks: [{
      task_type: 'conversation',
      toolchain: { execution: 'sequential', pipelines: [['transcriber', 'llm', 'synthesizer']] },
      tools_config: {
        llm_agent: { agent_type: 'simple_llm_agent', agent_flow_type: 'streaming', llm_config: { provider: 'custom', family: 'custom', model, base_url: `${base}/voice/llm`, max_tokens: 400, temperature: 0 } },
        transcriber: { provider: 'sarvam', model: 'saaras:v4', language: l, stream: true },
        synthesizer: { provider: 'sarvam', stream: true, buffer_size: 100, provider_config: { model: 'bulbul:v3', voice: 'Priya', voice_id: 'priya', language: l } },
        input: { provider: 'plivo', format: 'wav' }, output: { provider: 'plivo', format: 'wav' },
      },
      task_config: { hangup_after_silence: 12, call_terminate: 240, hangup_after_LLMCall: false, check_if_user_online: false, use_fillers: false, backchanneling: false, ambient_noise: false, voicemail: false, number_of_words_for_interruption: 2 },
    }],
  },
  agent_prompts: { task_1: { system_prompt: 'Replies come from the NDR Rescue server. call_token={{call_token}}' } },
});

/** The name our server is registered under. Bolna looks for it in our /models list, and refuses a name it already has. */
export const modelName = (cfg: Config, llmKey: string) => `ndr-rescue-${stableHash([cfg.BOLNA_API_KEY, llmKey, cfg.PUBLIC_BASE_URL]).slice(0, 8)}`;

export class Bolna {
  private mutex = new KeyedMutex();
  /** llmKey is what Bolna must present when it asks our server for a reply. */
  constructor(private cfg: Config, private db: Db, private llmKey: string, private statusUrl: string) {}

  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.cfg.BOLNA_BASE_URL}${path}`, { method: 'POST', headers: { authorization: `Bearer ${this.cfg.BOLNA_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
      .catch((e: Error) => { throw new BolnaError(`Bolna did not answer (${e.name})`, 0); });
    const raw = await res.text();
    let b: Record<string, unknown> = {};
    try { b = JSON.parse(raw) as Record<string, unknown>; } catch { /* some errors are plain text */ }
    if (res.ok) return b;
    // Their message names the setting at fault. Phone numbers in it stay out of logs and the console.
    const said = [b.message, b.detail, b.error].find((x) => x !== undefined && x !== null && x !== '');
    const why = (typeof said === 'string' ? said : JSON.stringify(said ?? '')).replace(/\+?\d{8,}/g, '[number]').slice(0, 200);
    logger.warn({ status: res.status, path: path.split('?')[0], why }, 'bolna refused a request');
    throw new BolnaError(`Bolna refused (${res.status})${why && why !== '""' ? `: ${why}` : ''}`, res.status);
  }

  /** Remembered in the database, so a restart doesn't create duplicates. A changed URL, key or setup makes a new one. */
  private async once(name: string, hash: string, make: () => Promise<string>): Promise<string> {
    const key = `bolna:${name}`;
    const old = (await this.db.query<{ value: { id: string; hash: string } }>('SELECT value FROM kv WHERE key=$1', [key]))[0]?.value;
    if (old?.hash === hash) return old.id;
    const id = await make();
    await this.db.query('INSERT INTO kv(key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [key, JSON.stringify({ id, hash })]);
    return id;
  }

  private agentFor(l: Spoken): Promise<string> {
    return this.mutex.run('setup', async () => {
      const base = this.cfg.PUBLIC_BASE_URL!, account = stableHash([this.cfg.BOLNA_API_KEY, this.llmKey, base]), model = modelName(this.cfg, this.llmKey);
      await this.once('model', account, async () => {
        await this.post('/user/model/custom', { custom_model_name: model, custom_model_url: `${base}/voice/llm`, custom_model_key: this.llmKey, custom_model_family: 'custom' })
          .catch((e: BolnaError) => { if (e.status !== 409) throw e; /* registered by an earlier run */ });
        return model;
      });
      const body = agentBody(l, model, base, this.statusUrl);
      return this.once(`agent:${l}`, stableHash([account, body]), async () => {
        const r = await this.post('/v2/agent', body);
        if (typeof r.agent_id !== 'string') throw new BolnaError('Bolna did not return an agent id', 502);
        return r.agent_id;
      });
    });
  }

  async call(l: Spoken, to: string, data: { opening: string; call_token: string }): Promise<string | null> {
    const from = this.cfg.BOLNA_FROM;
    const place = async () => this.post('/call', { agent_id: await this.agentFor(l), recipient_phone_number: to, ...(from ? { from_phone_number: from } : {}), user_data: data });
    // Someone deleted the agent on Bolna's side: forget it and make it again, once.
    const r = await place().catch(async (e: BolnaError) => {
      if (e.status !== 404) throw e;
      await this.db.query(`DELETE FROM kv WHERE key LIKE 'bolna:%'`);
      return place();
    });
    return typeof r.execution_id === 'string' ? r.execution_id : null;
  }
}
