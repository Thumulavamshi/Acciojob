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

  LLM_ENABLED: bool(true),
  /** Free key from console.groq.com. Each model has its own quota, so the second is a real backup. */
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODELS: z.string().default('openai/gpt-oss-120b,openai/gpt-oss-20b'),
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  /** Optional backup from aistudio.google.com. On the free tier, Google's reviewers may read inputs. */
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODELS: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta/openai'),
  /** 0 on free tiers. Set it after moving to a paid plan so cost per rescue stays true. */
  LLM_INR_PER_MTOK: z.coerce.number().default(0),
  LLM_TIMEOUT_MS: int(8_000),

  /** Turns on /api/eval/*. Off by default: these routes bypass ops login. */
  EVAL_HOOKS_ENABLED: bool(false),
  /** Public demo at /lab: a simulated TMS and its own tables, never the pilot's data. */
  LAB_ENABLED: bool(true),
  OPS_PASSWORD: z.string().optional(),
  /** Lets people look around the console without the password. For demos on the sandbox only: never with real customers. */
  GUEST_ACCESS: bool(false),
  /** Encrypts TMS keys at rest and signs sessions. Required in production. */
  APP_SECRET: z.string().min(16).optional(),
  /** Public https URL of this service; enables the TMS webhook and voice calls. */
  PUBLIC_BASE_URL: z.string().url().optional(),

  /** Opens our own public address this often so a free host doesn't put us to sleep. 0 turns it off. Production only. */
  KEEP_AWAKE_MIN: int(5),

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

  /** From platform.bolna.ai. Turns on calls together with VOICE_TEST_NUMBER. */
  BOLNA_API_KEY: z.string().optional(),
  /** Your own number on Bolna. Unset: Bolna's shared number, which only reaches phones verified there. */
  BOLNA_FROM: z.string().optional(),
  BOLNA_BASE_URL: z.string().url().default('https://api.bolna.ai'),
  /** Every call goes here instead of to the customer. Sandbox phone numbers may belong to real people. */
  VOICE_TEST_NUMBER: z.string().optional(),
  VOICE_CALL_CUSTOMERS: bool(false),
  /** A runaway loop must not drain the calling credit or ring someone all day. */
  VOICE_MAX_PER_DAY: int(20),
  /** With a test number set, an ignored "Test NDR" is reminded, then phoned, after this many minutes each. */
  VOICE_TEST_WAIT_MIN: int(3),
  /** Assumed price per call, used only for the cost metric. */
  VOICE_COST_INR: z.coerce.number().default(10),
});
export type Config = z.output<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty value in a .env file means "not set".
  const r = Env.safeParse(Object.fromEntries(Object.entries({ ...env, PUBLIC_BASE_URL: env.PUBLIC_BASE_URL || env.RENDER_EXTERNAL_URL }).filter(([, v]) => v !== '' && v !== undefined)));
  if (!r.success) throw new Error(`Invalid configuration: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  if (r.data.NODE_ENV === 'production') {
    const missing = (['APP_SECRET', 'OPS_PASSWORD'] as const).filter((k) => !r.data[k]);
    if (missing.length) throw new Error(`Invalid configuration: ${missing.join(', ')} must be set in production`);
  }
  return r.data;
}
