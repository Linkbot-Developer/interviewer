// When an AI interview happens, as the recruiter set it. Pure: shared by the server actions, the candidate's
// slot route and the browser.

import { z } from "zod";

export type Timing = "anytime" | "fixed" | "pick";
export type PickWindow = { from: number; to: number };

const instant = z.iso.datetime({ offset: true });

/** What the invite and edit forms send. Instants are ISO strings with an offset; windows are instant pairs. */
export const timingInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("anytime") }),
  z.object({ kind: z.literal("fixed"), at: instant }),
  z.object({ kind: z.literal("pick"), windows: z.array(z.object({ from: instant, to: instant })).max(20) }),
]);
export type TimingInput = z.infer<typeof timingInputSchema>;

export type ParsedTiming = { timing: Timing; scheduledAt: Date | null; pickWindows: PickWindow[] | null };

export const MAX_WINDOWS = 5;
/** The furthest a link's expiry can be set ahead. */
export const MAX_EXPIRY_DAYS = 90;
/** Slots start on this grid inside a window. */
export const SLOT_MS = 30 * 60_000;
/** A slot must start at least this far ahead, so the candidate has time to get ready. */
export const LEAD_MS = 15 * 60_000;

/**
 * Checks a timing against the link's expiry. `minutes` is the interview length with extra time: a fixed time or
 * window must leave room to finish before the link stops working.
 */
export function parseTiming(input: TimingInput | undefined, o: { now: Date; expiresAt: Date; minutes: number }): ParsedTiming | { error: string } {
  if (!input || input.kind === "anytime") return { timing: "anytime", scheduledAt: null, pickWindows: null };
  const len = o.minutes * 60_000;
  const now = o.now.getTime();
  const end = o.expiresAt.getTime();
  if (input.kind === "fixed") {
    const at = Date.parse(input.at);
    if (Number.isNaN(at)) return { error: "Pick a date and time." };
    if (at < now - 5 * 60_000) return { error: "The interview time is in the past." };
    if (at + len > end) return { error: "The interview would end after the link expires. Pick an earlier time or a later expiry date." };
    return { timing: "fixed", scheduledAt: new Date(at), pickWindows: null };
  }
  const windows = input.windows.map((w) => ({ from: Date.parse(w.from), to: Date.parse(w.to) }));
  if (windows.length === 0) return { error: "Add at least one window the candidate can pick from." };
  if (windows.length > MAX_WINDOWS) return { error: `Use at most ${MAX_WINDOWS} windows.` };
  for (const [i, w] of windows.entries()) {
    const n = windows.length > 1 ? ` ${i + 1}` : "";
    if (Number.isNaN(w.from) || Number.isNaN(w.to)) return { error: `Give window${n} a start and an end.` };
    if (w.to - w.from < len) return { error: `Window${n} is shorter than the interview (${o.minutes} minutes).` };
    if (w.to < now + LEAD_MS + len) return { error: `Window${n} is already over.` };
    if (w.to > end) return { error: `Window${n} ends after the link expires. Pick a later expiry date.` };
  }
  return { timing: "pick", scheduledAt: null, pickWindows: windows.sort((a, b) => a.from - b.from) };
}

/** The start times a candidate can pick: on the half-hour grid, inside a window, with room to finish, not too soon. */
export function slots(windows: PickWindow[], minutes: number, now: number): number[] {
  const len = minutes * 60_000;
  const out = new Set<number>();
  for (const w of windows) {
    const first = Math.ceil(Math.max(w.from, now + LEAD_MS) / SLOT_MS) * SLOT_MS;
    for (let t = first; t + len <= w.to; t += SLOT_MS) out.add(t);
  }
  return [...out].sort((a, b) => a - b);
}
