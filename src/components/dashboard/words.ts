// The dashboard's numbers in words.
import { DAY_MS, HOUR_MS } from "@/lib/time-units";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A count, its noun and its verb: "1 link is", "3 links are". */
export const countWith = (n: number, noun: string, verbOne: string, verbMany: string) => `${plural(n, noun)} ${n === 1 ? verbOne : verbMany}`;

export const percent = (rate: number) => `${Math.round(rate * 100)}%`;

/** A duration as people say it: "Under 1 hour", "5 hours", "2.5 days", "12 days". */
export function durationText(ms: number): string {
  if (ms < HOUR_MS) return "Under 1 hour";
  if (ms < 2 * DAY_MS) return plural(Math.round(ms / HOUR_MS), "hour");
  const days = ms / DAY_MS;
  return `${days < 10 ? Number(days.toFixed(1)) : Math.round(days)} days`;
}

/** How long something has waited: "less than a day", "1 day", "6 days". */
export function ageText(ms: number): string {
  return ms < DAY_MS ? "less than a day" : plural(Math.floor(ms / DAY_MS), "day");
}

const before = (days: number) => `the ${days} days before`;

/** A count against the period before: "4 more than the 30 days before". "None in…" when there is nothing to compare with. */
export function countDelta(current: number, previous: number, days: number): string {
  const d = current - previous;
  if (previous === 0 && current > 0) return `None in ${before(days)}`;
  if (d === 0) return `Same as ${before(days)}`;
  return `${Math.abs(d)} ${d > 0 ? "more" : "fewer"} than ${before(days)}`;
}

/** A rate against the period before, in percentage points. */
export function rateDelta(current: number | null, previous: number | null, days: number): string {
  if (current === null || previous === null) return `No figure for ${before(days)}`;
  const d = Math.round(current * 100) - Math.round(previous * 100);
  if (d === 0) return `Same as ${before(days)}`;
  return `${plural(Math.abs(d), "point")} ${d > 0 ? "higher" : "lower"} than ${before(days)}`;
}

/** A median time against the period before: "6 hours faster than the 30 days before". */
export function durationDelta(current: number | null, previous: number | null, days: number): string {
  if (current === null || previous === null) return `No figure for ${before(days)}`;
  const d = current - previous;
  if (Math.abs(d) < HOUR_MS) return `About the same as ${before(days)}`;
  return `${durationText(Math.abs(d)).toLowerCase()} ${d < 0 ? "faster" : "slower"} than ${before(days)}`;
}

const ZONE = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
const CLOCK = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const FULL_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const MEDIUM_DATE = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
const daysBetween = (from: number, to: number) => Math.round((dayStart(to) - dayStart(from)) / DAY_MS);

/** A day in full, for the chart's tooltip and table: "Mon 14 Dec". */
export const fullDay = (ms: number) => FULL_DAY.format(ms);

/** A coming time: "Today, 14:00 UTC", "Tomorrow, 09:30 UTC", "Sat 19 Dec, 10:00 UTC". */
export function whenText(ms: number, now: number): string {
  const ahead = daysBetween(now, ms);
  const day = ahead === 0 ? "Today" : ahead === 1 ? "Tomorrow" : fullDay(ms);
  return `${day}, ${CLOCK.format(ms)}${ZONE ? ` ${ZONE}` : ""}`;
}

/** A past day: "Today", "Yesterday", "5 days ago", or the date after 30 days. */
export function sinceText(ms: number, now: number): string {
  const ago = daysBetween(ms, now);
  if (ago <= 0) return "Today";
  if (ago === 1) return "Yesterday";
  if (ago < 30) return `${ago} days ago`;
  return MEDIUM_DATE.format(ms);
}

/** A day on the chart's axis: "Mon" in a week, "14 Dec" otherwise. */
export function axisDay(ms: number, days: number): string {
  return (days <= 7 ? WEEKDAY : DAY_MONTH).format(ms);
}

/** The top of a count axis: twice a 1, 2 or 5 step, so the middle line is a whole number. At least 2. */
export function axisTop(max: number): number {
  if (max <= 2) return 2;
  const half = max / 2;
  const mag = 10 ** Math.floor(Math.log10(half));
  const step = [1, 2, 5, 10].map((f) => f * mag).find((s) => s >= half)!;
  return 2 * step;
}

type Today = {
  toReview: number;
  /** When the interview that has waited longest was finished (ms). */
  oldestWaitingAt: number | null;
  secondRatings: number;
  toImport: number;
  scheduledToday: number;
  expiring: number;
  expiringDays: number;
};

function reviewLine(toReview: number, oldestWaitingAt: number | null, now: number): string {
  if (toReview === 0) return "Nothing is waiting for your review.";
  const wait = oldestWaitingAt !== null && now - oldestWaitingAt >= DAY_MS ? ageText(now - oldestWaitingAt) : null;
  return toReview === 1
    ? `1 interview is waiting for your review${wait ? `, for ${wait}` : ""}.`
    : `${toReview} interviews are waiting for your review${wait ? `, the oldest for ${wait}` : ""}.`;
}

/** The page's lead: what waits for the recruiter today, in a few short sentences. */
export function todayText(t: Today, now: number): string {
  const lines = [reviewLine(t.toReview, t.oldestWaitingAt, now)];
  if (t.secondRatings > 0) lines.push(`${countWith(t.secondRatings, "interview", "needs", "need")} your second rating.`);
  if (t.toImport > 0) lines.push(`${countWith(t.toImport, "transcript", "is", "are")} waiting to be imported.`);
  if (t.scheduledToday > 0) lines.push(`${countWith(t.scheduledToday, "interview", "is", "are")} scheduled today.`);
  if (t.expiring > 0) lines.push(`${countWith(t.expiring, "unused link", "runs", "run")} out in the next ${t.expiringDays} days.`);
  return lines.join(" ");
}
