/** All customer-facing dates are Indian Standard Time, whatever the server's zone. */
export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

const IST_OFFSET_MS = 5.5 * 3600_000;

/** Calendar date (YYYY-MM-DD) in IST. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
export function istHour(d: Date): number {
  return new Date(d.getTime() + IST_OFFSET_MS).getUTCHours();
}
/** Calendar arithmetic on YYYY-MM-DD strings; no timezone involved. */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** 0 = Sunday ... 6 = Saturday */
export function weekday(isoDate: string): number {
  return new Date(`${isoDate}T00:00:00Z`).getUTCDay();
}
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
