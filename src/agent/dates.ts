import { addDays, diffDays, weekday } from '../lib/clock.js';
import { SLOTS, type Slot } from './types.js';

export const MAX_DAYS_AHEAD = 3;
/** Last hour (IST) at which a slot can still be asked for on the same day. */
const SAME_DAY_CUTOFF: Record<Slot, number> = { morning: 9, afternoon: 13, evening: 18 };

export const openSlots = (date: string, today: string, hour: number): Slot[] => (date === today ? SLOTS.filter((s) => hour < SAME_DAY_CUTOFF[s]) : [...SLOTS]);

/** Bookable days, today to 3 ahead, never a Sunday (client brief). */
export function bookableDays(today: string, hour: number): string[] {
  return Array.from({ length: MAX_DAYS_AHEAD + 1 }, (_, i) => addDays(today, i)).filter((d) => weekday(d) !== 0 && openSlots(d, today, hour).length > 0);
}

export type DateProblem = 'no_sunday' | 'too_far' | 'day_past' | 'slot_gone';
/** Checks a request; on failure proposes the nearest day that works. */
export function checkDate(date: string, slot: Slot | undefined, today: string, hour: number): { ok: true } | { ok: false; problem: DateProblem; suggest: string } {
  const days = bookableDays(today, hour).filter((d) => !slot || openSlots(d, today, hour).includes(slot));
  if (days.includes(date)) return { ok: true };
  const ahead = diffDays(today, date);
  const problem: DateProblem = ahead < 0 ? 'day_past' : ahead > MAX_DAYS_AHEAD ? 'too_far' : weekday(date) === 0 ? 'no_sunday' : 'slot_gone';
  const suggest = ahead < 0 ? days[0]! : days.find((d) => d > date) ?? days.at(-1)!;
  return { ok: false, problem, suggest };
}
