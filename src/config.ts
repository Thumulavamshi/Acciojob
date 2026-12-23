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

  TMS_BASE_URL: z.string().url().default('https://d2fx6o52qv8n2b.cloudfront.net'),
  TMS_API_KEY: z.string().optional(),
  TMS_RATE_LIMIT_PER_MIN: int(28),

  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_ENABLED: bool(true),
  LLM_MODEL: z.string().default('claude-opus-5-6'),
  LLM_TIMEOUT_MS: int(8_000),

  /** Turns on /api/eval/*. Off by default: these routes bypass ops login. */
  EVAL_HOOKS_ENABLED: bool(false),
  OPS_PASSWORD: z.string().optional(),
  /** Encrypts TMS keys at rest and signs sessions. Required in production. */
  APP_SECRET: z.string().min(16).optional(),
  /** Public https URL of this service; enables the TMS webhook and voice calls. */
  PUBLIC_BASE_URL: z.string().url().optional(),

  /** auto: open a chat for each new NDR. manual: only when the desk clicks. */
  OUTREACH_MODE: z.enum(['auto', 'manual']).default('auto'),
  OUTREACH_PER_MIN: int(20),
  OUTREACH_MAX_AGE_HOURS: int(120),
  REMINDER_AFTER_MIN: int(120),
  ESCALATE_AFTER_MIN: int(240),
  /** No unprompted messages outside these IST hours. */
  QUIET_BEFORE_HOUR: int(8),
  QUIET_AFTER_HOUR: int(21),
  POLL_SECONDS: int(60),
  /** How long a customer waits for a TMS write before we say it is still pending. */
  WRITE_BUDGET_MS: int(20_000),
  EVAL_WRITE_BUDGET_MS: int(75_000),
  /** Assumed channel price per outbound message, used only for the cost metric. */
  CHANNEL_COST_INR: z.coerce.number().default(0.15),

  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM: z.string().optional(),
});
export type Config = z.output<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty value in a .env file means "not set".
  const r = Env.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!r.success) throw new Error(`Invalid configuration: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  if (r.data.NODE_ENV === 'production') {
    const missing = (['APP_SECRET', 'OPS_PASSWORD'] as const).filter((k) => !r.data[k]);
    if (missing.length) throw new Error(`Invalid configuration: ${missing.join(', ')} must be set in production`);
  }
  return r.data;
}
