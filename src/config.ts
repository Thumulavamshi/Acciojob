import { z } from 'zod';

const bool = (d: boolean) => z.string().optional().transform((v) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v)));
const int = (d: number) => z.coerce.number().int().optional().transform((v) => v ?? d);

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: int(8080),
  HOST: z.string().default('0.0.0.0'),
  /** Postgres in production. Unset: embedded Postgres (PGlite) under DATA_DIR. */
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('.data'),

  TMS_BASE_URL: z.string().url().default('https://d1koyi9gmfyw6w.cloudfront.net'),
  TMS_API_KEY: z.string().optional(),
  TMS_RATE_LIMIT_PER_MIN: int(28),

  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_ENABLED: bool(true),
  LLM_MODEL: z.string().default('claude-opus-5-6'),
  LLM_TIMEOUT_MS: int(8_000),

  /** Turns on /api/eval/*. Off by default: these routes bypass ops login. */
  EVAL_HOOKS_ENABLED: bool(false),
  OPS_PASSWORD: z.string().optional(),
});
export type Config = z.output<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = Env.safeParse(env);
  if (!r.success) throw new Error(`Invalid configuration: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}
