import { pino } from 'pino';
import { redact, redactDeep } from '../safety/pii.js';

/** Every log line passes through redaction; there is no unmasked logging path. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.VITEST ? 'silent' : 'info'),
  base: undefined,
  hooks: {
    logMethod(args, method) {
      const safe = args.map((a) => (typeof a === 'string' ? redact(a) : redactDeep(a)));
      return method.apply(this, safe as Parameters<typeof method>);
    },
  },
});
