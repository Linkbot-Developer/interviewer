// Pure period, day and number helpers for the dashboard figures. Times are ms in the server's time zone.

export const PERIODS = [7, 30, 90] as const;
export type PeriodDays = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: PeriodDays = 30;

/** The `?period=` value, or the default for anything else. */
export function parsePeriod(raw: unknown): PeriodDays {
  const n = Number(raw);
  return PERIODS.find((p) => p === n) ?? DEFAULT_PERIOD;
}

/** Local midnight of the day that holds `ms`. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** `ms` moved by whole calendar days. */
export function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

export type Window = { days: PeriodDays; start: number; end: number; prevStart: number };

/** The last `days` days with today included, and the same number of days just before them. */
export function periodWindow(now: Date, days: PeriodDays): Window {
  const start = addDays(startOfDay(now.getTime()), -(days - 1));
  return { days, start, end: now.getTime(), prevStart: addDays(start, -days) };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Finished as a share of the links that are settled (finished or not finished). Null while none are settled. */
export function completionRate(finished: number, unfinished: number): number | null {
  return finished + unfinished === 0 ? null : finished / (finished + unfinished);
}

/** One count per day of the window, oldest first; a day with nothing is 0. Times outside the window are ignored. */
export function dailyCounts(times: number[], w: Pick<Window, "start" | "end">): { day: number; count: number }[] {
  const days: number[] = [];
  for (let d = w.start; d <= w.end; d = addDays(d, 1)) days.push(d);
  const at = new Map(days.map((d, i) => [d, i]));
  const counts = days.map(() => 0);
  for (const t of times) {
    const i = t >= w.start && t <= w.end ? at.get(startOfDay(t)) : undefined;
    if (i !== undefined) counts[i]! += 1;
  }
  return days.map((day, i) => ({ day, count: counts[i]! }));
}
