import type { Candidate } from "@/lib/db/schema";
import { slots } from "@/lib/timing";

/** The start times (UTC ms) a candidate can pick: slots in the recruiter's windows that end before the link expires. */
export function offeredSlots(c: Pick<Candidate, "pickWindows" | "tokenExpiresAt">, minutes: number, now: number): number[] {
  const lastStart = c.tokenExpiresAt.getTime() - minutes * 60_000;
  return slots(c.pickWindows ?? [], minutes, now).filter((t) => t <= lastStart);
}
