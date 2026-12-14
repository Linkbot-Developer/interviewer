import type { BusyWindow } from "./types";

// Pure helpers for "am I free then?". They know nothing about any calendar system: they work on the
// busy windows an adapter returns, which hold start and end times only.

/** The busy windows that overlap [start, end). A window that only touches the edge does not count. */
export const conflictsWith = (busy: BusyWindow[], start: Date, end: Date): BusyWindow[] =>
  busy.filter((b) => b.start.getTime() < end.getTime() && b.end.getTime() > start.getTime()).sort((a, b) => a.start.getTime() - b.start.getTime());

function localParts(formatter: Intl.DateTimeFormat, at: Date) {
  const p = Object.fromEntries(formatter.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export type SuggestOptions = {
  busy: BusyWindow[];
  /** Earliest moment to suggest (never earlier than `now`). */
  from: Date;
  /** How many days ahead to look. */
  days: number;
  /** Length of the slot to find, in minutes, including any buffer. */
  minutes: number;
  /** IANA zone whose working hours apply: the recruiter's. */
  timeZone: string;
  now?: Date;
  /** Working hours, in whole hours of the zone. Defaults: 9 to 18, Monday to Friday. */
  workStart?: number;
  workEnd?: number;
  /** Granularity of start times, in minutes. */
  step?: number;
  /** At most this many suggestions, at most one per day, earliest first. */
  max?: number;
};

/** Free slots inside working hours, one per day, earliest first. Returns [] when the zone is not valid. */
export function suggestSlots(o: SuggestOptions): Date[] {
  const { busy, days, minutes, timeZone } = o;
  const step = o.step ?? 30;
  const workStart = (o.workStart ?? 9) * 60;
  const workEnd = (o.workEnd ?? 18) * 60;
  const max = o.max ?? 3;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch {
    return [];
  }
  const floor = Math.max(o.from.getTime(), (o.now ?? new Date()).getTime());
  const stepMs = step * 60_000;
  let t = Math.ceil(floor / stepMs) * stepMs;
  const last = floor + days * 24 * 3600_000;
  const days_picked = new Set<string>();
  const found: Date[] = [];
  for (; t <= last && found.length < max; t += stepMs) {
    const at = new Date(t);
    const local = localParts(formatter, at);
    if (local.weekday === "Sat" || local.weekday === "Sun") continue;
    if (days_picked.has(local.day)) continue;
    if (local.minutes < workStart || local.minutes + minutes > workEnd) continue;
    if (conflictsWith(busy, at, new Date(t + minutes * 60_000)).length > 0) continue;
    days_picked.add(local.day);
    found.push(at);
  }
  return found;
}
