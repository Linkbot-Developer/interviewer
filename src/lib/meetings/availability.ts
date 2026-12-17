// Pure helpers that find conflicts and free slots in the busy windows a calendar adapter returns.

import type { BusyWindow } from "./types";

/** The busy windows that overlap [start, end), earliest first. A window that only touches the edge does not count. */
export const conflictsWith = (busy: BusyWindow[], start: Date, end: Date): BusyWindow[] =>
  busy.filter((b) => b.start.getTime() < end.getTime() && b.end.getTime() > start.getTime()).sort((a, b) => a.start.getTime() - b.start.getTime());

function localParts(formatter: Intl.DateTimeFormat, at: Date) {
  const p = Object.fromEntries(formatter.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

type SuggestOptions = {
  busy: BusyWindow[];
  /** Earliest moment to suggest, never earlier than `now`. */
  from: Date;
  days: number;
  /** Slot length in minutes, including any buffer. */
  minutes: number;
  /** IANA zone whose working hours apply. */
  timeZone: string;
  now?: Date;
  /** Working hours in whole hours of the zone, 9 to 18 by default. */
  workStart?: number;
  workEnd?: number;
  /** Granularity of start times in minutes. */
  step?: number;
  max?: number;
};

/** Free weekday slots inside working hours, at most one per day, earliest first. Returns [] when the zone is not valid. */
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
  const last = floor + days * 24 * 3600_000;
  const daysPicked = new Set<string>();
  const found: Date[] = [];
  for (let t = Math.ceil(floor / stepMs) * stepMs; t <= last && found.length < max; t += stepMs) {
    const at = new Date(t);
    const local = localParts(formatter, at);
    if (local.weekday === "Sat" || local.weekday === "Sun") continue;
    if (daysPicked.has(local.day)) continue;
    if (local.minutes < workStart || local.minutes + minutes > workEnd) continue;
    if (conflictsWith(busy, at, new Date(t + minutes * 60_000)).length > 0) continue;
    daysPicked.add(local.day);
    found.push(at);
  }
  return found;
}
