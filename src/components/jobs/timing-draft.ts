// The timing form's values, in the browser's local time, and their conversion to what the server actions take.
import type { TimingInput } from "@/lib/timing";

export type TimingKind = "anytime" | "fixed" | "pick";
export type TimingWindow = { from: string; to: string };
export type TimingDraft = { kind: TimingKind; at: string; windows: TimingWindow[]; /** yyyy-mm-dd: the link works until the end of this day. */ expiresOn: string };

export const EMPTY_WINDOW: TimingWindow = { from: "", to: "" };

const two = (n: number) => String(n).padStart(2, "0");
const dateValue = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** A date as a datetime-local input value, yyyy-mm-ddTHH:MM in local time. */
export const localValue = (d: Date) => `${dateValue(d)}T${two(d.getHours())}:${two(d.getMinutes())}`;

export const defaultDraft = (ttlDays = 7, now = new Date()): TimingDraft => ({ kind: "anytime", at: "", windows: [EMPTY_WINDOW], expiresOn: dateValue(new Date(now.getTime() + ttlDays * 86_400_000)) });

/** A stored invite's timing in UTC ms. */
export type StoredTiming = { timing: TimingKind; scheduledAt: number | null; pickWindows: { from: number; to: number }[] | null; tokenExpiresAt: number };

export function draftFrom(c: StoredTiming): TimingDraft {
  return {
    kind: c.timing,
    at: c.timing === "fixed" && c.scheduledAt ? localValue(new Date(c.scheduledAt)) : "",
    windows: c.pickWindows?.length ? c.pickWindows.map((w) => ({ from: localValue(new Date(w.from)), to: localValue(new Date(w.to)) })) : [EMPTY_WINDOW],
    expiresOn: dateValue(new Date(c.tokenExpiresAt)),
  };
}

/** What still needs filling in, as a sentence; null when the server can judge the rest. */
export function draftProblem(d: TimingDraft): string | null {
  if (!d.expiresOn) return "Pick the date the link stops working.";
  if (d.kind === "fixed" && !d.at) return "Pick a date and time.";
  if (d.kind === "pick" && d.windows.some((w) => !w.from || !w.to)) return "Give each window a start and an end.";
  return null;
}

/** The draft as the server actions take it: instants with an offset, and the end of the expiry day in local time. */
export function draftToInput(d: TimingDraft): { timing: TimingInput; expiresAt: string } {
  const iso = (local: string) => new Date(local).toISOString();
  const expiresAt = new Date(`${d.expiresOn}T23:59:59`).toISOString();
  if (d.kind === "fixed") return { timing: { kind: "fixed", at: iso(d.at) }, expiresAt };
  if (d.kind === "pick") return { timing: { kind: "pick", windows: d.windows.map((w) => ({ from: iso(w.from), to: iso(w.to) })) }, expiresAt };
  return { timing: { kind: "anytime" }, expiresAt };
}
