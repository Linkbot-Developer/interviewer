import type { InviteResult } from "@/app/dashboard/actions";

// The AI invite form is a list of people. Each row becomes one call to the existing create-invite action,
// one after another, and a row that fails does not stop the others.

export type InviteRow = { id: string; name: string; email: string; timeFactor: number; allowText: boolean; /** Date and time of the interview as a datetime-local value, in the recruiter's zone; empty when none was given. */ startsAt: string };
export type Created = { row: InviteRow; result: Extract<InviteResult, { ok: true }> };
export type Failed = { row: InviteRow; error: string };

export const blankRow = (id: string): InviteRow => ({ id, name: "", email: "", timeFactor: 100, allowText: false, startsAt: "" });

// Same bar as the server's schema: a name of two characters, and something that looks like an address.
// The server stays the judge (z.email); this only decides whether the button is ready.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function rowProblem(row: Pick<InviteRow, "name" | "email">): "name" | "email" | null {
  if (row.name.trim().length < 2) return "name";
  if (!EMAIL.test(row.email.trim())) return "email";
  return null;
}

/** Why the button is not ready: the first thing to fix, as a sentence. Null when every row is ready. */
export function batchBlocker(rows: (Pick<InviteRow, "name" | "email"> & { startsAt?: string })[], opts: { needsTime?: boolean } = {}): string | null {
  for (const [i, r] of rows.entries()) {
    const problem = rowProblem(r);
    if (problem === "name") return `Enter a name for person ${i + 1}.`;
    if (problem === "email") return `Enter a valid email for person ${i + 1}.`;
    // A calendar invitation needs a time to be sent for.
    if (opts.needsTime && !r.startsAt) return `Pick a date and time for person ${i + 1}, or turn the calendar invitation off.`;
  }
  return null;
}

/**
 * What one row sends to the create-invite action. With a calendar invitation asked for and a time given, the
 * time goes as an instant plus the recruiter's zone (a datetime-local value is their local time); otherwise
 * nothing about time is sent, so the result is exactly the link-only invite.
 */
export function aiInviteInput(row: InviteRow, sendInvitation: boolean, timeZone: string) {
  const base = { name: row.name.trim(), email: row.email.trim(), timeFactor: row.timeFactor, allowText: row.allowText, kind: "ai" as const };
  if (!sendInvitation || !row.startsAt) return base;
  const when = new Date(row.startsAt);
  if (Number.isNaN(when.getTime())) return base;
  return { ...base, startsAt: when.toISOString(), timeZone, sendInvitation: true };
}

/** No reply: the request may have reached the server, so the link may exist. Retrying blindly could invite the person twice. */
export const NETWORK_ERROR = "No reply from the server. This link may already have been created: reload the page and check the candidates list before you try again.";

/**
 * Creates the links in order, one at a time. `onProgress(n, total)` is called before each row. A refusal
 * or a thrown error is that row's failure; the rest carry on.
 */
export async function createBatch(
  rows: InviteRow[],
  create: (row: InviteRow) => Promise<InviteResult>,
  onProgress?: (n: number, total: number, row: InviteRow) => void,
): Promise<{ created: Created[]; failed: Failed[] }> {
  const created: Created[] = [];
  const failed: Failed[] = [];
  for (const [i, row] of rows.entries()) {
    onProgress?.(i + 1, rows.length, row);
    try {
      const result = await create(row);
      if (result.ok) created.push({ row, result });
      else failed.push({ row, error: result.error });
    } catch {
      failed.push({ row, error: NETWORK_ERROR });
    }
  }
  return { created, failed };
}

const two = (n: number) => String(n).padStart(2, "0");

/** A Date as the value a datetime-local field holds: the browser's local time, to the minute. */
export const toLocalInputValue = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
