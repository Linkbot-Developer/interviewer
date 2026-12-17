import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { jobs, settings, type Candidate, type Job } from "@/lib/db/schema";
import { findByToken } from "@/lib/invite";
import { invitationText } from "@/lib/meetings/calendar";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { loadSessionJob } from "@/lib/stages/guide";
import type { InterviewEvent } from "@/lib/ics";

/** When the interview takes place: the time the recruiter set or the candidate picked, the meeting's time, or the stage window's start. */
export const interviewStart = (c: Pick<Candidate, "scheduledAt" | "meetingAt" | "openAt">): Date | null => c.scheduledAt ?? c.meetingAt ?? c.openAt ?? null;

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

/**
 * The calendar event behind a private link, built only from that link's own row. Without a planned time, `reminderAt`
 * makes one for an "anytime" interview: a reminder at a time the candidate chose, before the link expires.
 */
export async function interviewEventForToken(db: Db, token: string, base: string, o: { now?: Date; reminderAt?: number } = {}): Promise<InterviewEvent | undefined> {
  const now = o.now ?? new Date();
  const link = await liveLink(db, token, now);
  if (!link) return undefined;
  const { c, job, minutes } = link;
  const planned = interviewStart(c);
  const reminder = !planned && c.timing === "anytime" && o.reminderAt !== undefined && o.reminderAt > now.getTime() && o.reminderAt + minutes * 60_000 <= c.tokenExpiresAt.getTime() ? new Date(o.reminderAt) : null;
  const start = planned ?? reminder;
  if (!start) return undefined;
  const [cfg] = await db.select({ agencyName: settings.agencyName }).from(settings).where(eq(settings.id, 1));
  const url = `${base}/i/${token}`;
  const meetingUrl = /^https:\/\/\S+$/.test(c.meetingRef ?? "") ? c.meetingRef : null;
  const text = invitationText({
    agencyName: cfg?.agencyName ?? "Interviewer",
    jobTitle: job.title,
    link: url,
    minutes,
    invite: c.kind === "meeting" && c.meetingProvider ? { kind: "meeting", providerLabel: MEETING_LABELS[c.meetingProvider], meetingUrl } : { kind: "ai" },
  });
  return {
    uid: `${c.id}@${new URL(base).hostname}`,
    sequence: Math.floor(now.getTime() / 1000),
    start,
    end: new Date(start.getTime() + (minutes + 5) * 60_000),
    title: text.title,
    description: text.description,
    url: text.joinUrl,
  };
}
