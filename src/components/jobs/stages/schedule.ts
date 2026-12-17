// Pure time helpers for scheduling stages: local times typed in a zone, converted to and from UTC.

const MIN = 60_000;

/** Minutes before the start a candidate may join, and after the planned end the window stays open. */
const EARLY_MIN = 10;
const LATE_MIN = 30;
export const EARLY_MS = EARLY_MIN * MIN;

/** A same-day gap between two stages shorter than this gets a note. */
const TIGHT_GAP_MIN = 60;

export function isValidZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function offsetMinutes(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / MIN);
}

/** "2026-12-18T14:00" typed in `tz` → UTC ms, or null when the text or the zone is not valid. */
export function zonedToUtc(local: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m || !isValidZone(tz)) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(guess)) return null;
  const first = guess - offsetMinutes(guess, tz) * MIN;
  return guess - offsetMinutes(first, tz) * MIN;
}

/** "Fri 18 Dec, 14:00" in `tz`. */
export function formatIn(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  return `${p("weekday")} ${p("day")} ${p("month")}, ${p("hour")}:${p("minute")}`;
}

/** "14:00" in `tz`. */
export function clockIn(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
}

/** "WIB", "SGT", "GMT+7": the short name of the zone at that instant. */
export function zoneName(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms)).find((x) => x.type === "timeZoneName")?.value ?? tz;
}

const dayKey = (ms: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(ms));

/** The start window for a stage that begins at `startMs` and runs `lengthMin`. */
export const windowFor = (startMs: number, lengthMin: number) => ({ openAt: startMs - EARLY_MS, closeAt: startMs + (lengthMin + LATE_MIN) * MIN });

type StageSlot = { title: string; lengthMin: number };
type SlotCheck = { error: string | null; note: string | null };

/** Checks the start time of every stage. `error` blocks creating the invitation; `note` never blocks. */
export function checkSlots(slots: StageSlot[], starts: (number | null)[], now: number, tz: string): SlotCheck[] {
  return slots.map((slot, i) => {
    const at = starts[i] ?? null;
    if (at === null) return { error: "Add a date and time.", note: null };
    if (at <= now) return { error: "Pick a time in the future.", note: null };
    const prevAt = i > 0 ? (starts[i - 1] ?? null) : null;
    if (prevAt === null) return { error: null, note: null };
    const prevLength = slots[i - 1]!.lengthMin;
    if (windowFor(at, slot.lengthMin).openAt < windowFor(prevAt, prevLength).closeAt) return { error: `Stage ${i + 1} must start after Stage ${i} ends.`, note: null };
    const prevEnds = prevAt + prevLength * MIN;
    const gap = Math.round((at - prevEnds) / MIN);
    if (gap < TIGHT_GAP_MIN && dayKey(prevEnds, tz) === dayKey(at, tz)) {
      return { error: null, note: `Stage ${i} ends about ${clockIn(prevEnds, tz)} and Stage ${i + 1} starts at ${clockIn(at, tz)}. That leaves ${gap} minutes.` };
    }
    return { error: null, note: null };
  });
}

/** The reason shown beside a disabled "Create invitation", or null when every stage is valid. */
export function scheduleBlocker(checks: SlotCheck[]): string | null {
  const bad = checks.find((c) => c.error);
  if (!bad) return null;
  return checks.some((c) => c.error === "Add a date and time.") ? "Add a date and time for every stage." : bad.error;
}
