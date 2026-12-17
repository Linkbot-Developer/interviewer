import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { jobs, settings, type Candidate, type Job } from "@/lib/db/schema";
import { findByToken } from "@/lib/invite";
import { invitationText, meetingInvite } from "@/lib/meetings/calendar";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { loadSessionJob } from "@/lib/stages/guide";
import type { InterviewEvent } from "@/lib/ics";

/** When the interview takes place: the time the recruiter set or the candidate picked, the meeting's time, or the stage window's start. */
export const interviewStart = (c: Pick<Candidate, "scheduledAt" | "meetingAt" | "openAt">): Date | null => c.scheduledAt ?? c.meetingAt ?? c.openAt ?? null;

/** The end of an interview's calendar slot: its length plus five minutes. */
export const interviewEnd = (start: Date, minutes: number): Date => new Date(start.getTime() + (minutes + 5) * 60_000);

/** The interview's length in minutes as the candidate has it: a stage's own length and their extra time. */
export async function sessionMinutes(db: Db, job: Job, c: Candidate): Promise<number> {
  return c.kind === "meeting" ? job.lengthMinutes : Math.round(((await loadSessionJob(db, job, c)).lengthMinutes * c.timeFactor) / 100);
}

/** A private link that still works, with its job and length. Undefined for an unknown, erased, cancelled or expired link. */
export async function liveLink(db: Db, token: string, now = new Date()): Promise<{ c: Candidate; job: Job; minutes: number } | undefined> {
  const c = await findByToken(db, token);
  if (!c || c.deletedAt || c.cancelledAt || c.tokenExpiresAt.getTime() <= now.getTime()) return undefined;
  const [job] = await db.select().from(jobs).where(eq(jobs.id, c.jobId));
  if (!job) return undefined;
  return { c, job, minutes: await sessionMinutes(db, job, c) };
}

/** A reminder start for an "anytime" interview: a future time the candidate chose, early enough to finish before the link expires. */
function reminderStart(c: Candidate, minutes: number, reminderAt: number | undefined, now: Date): Date | null {
  if (c.timing !== "anytime" || reminderAt === undefined || reminderAt <= now.getTime()) return null;
  return reminderAt + minutes * 60_000 <= c.tokenExpiresAt.getTime() ? new Date(reminderAt) : null;
}

/**
 * The calendar event behind a private link, built only from that link's own row. Without a planned time, `reminderAt`
 * sets the start of an "anytime" interview.
 */
export async function interviewEventForToken(db: Db, token: string, base: string, o: { now?: Date; reminderAt?: number } = {}): Promise<InterviewEvent | undefined> {
  const now = o.now ?? new Date();
  const link = await liveLink(db, token, now);
  if (!link) return undefined;
  const { c, job, minutes } = link;
  const start = interviewStart(c) ?? reminderStart(c, minutes, o.reminderAt, now);
  if (!start) return undefined;
  const [cfg] = await db.select({ agencyName: settings.agencyName }).from(settings).where(eq(settings.id, 1));
  const text = invitationText({
    agencyName: cfg?.agencyName ?? "Interviewer",
    jobTitle: job.title,
    link: `${base}/i/${token}`,
    minutes,
    invite: c.kind === "meeting" && c.meetingProvider ? meetingInvite(MEETING_LABELS[c.meetingProvider], c.meetingRef) : { kind: "ai" },
  });
  return {
    uid: `${c.id}@${new URL(base).hostname}`,
    sequence: Math.floor(now.getTime() / 1000),
    start,
    end: interviewEnd(start, minutes),
    title: text.title,
    description: text.description,
    url: text.joinUrl,
  };
}
