import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { jobs, settings, type Candidate } from "@/lib/db/schema";
import { findByToken } from "@/lib/invite";
import { invitationText } from "@/lib/meetings/calendar";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { loadSessionJob } from "@/lib/stages/guide";
import type { InterviewEvent } from "@/lib/ics";

/** When the interview takes place: the time the recruiter gave, the meeting's time, or the stage window's start. */
export const interviewStart = (c: Pick<Candidate, "scheduledAt" | "meetingAt" | "openAt">): Date | null => c.scheduledAt ?? c.meetingAt ?? c.openAt ?? null;

/**
 * The calendar event behind a private link, built only from that link's own row. Undefined for an unknown, erased,
 * cancelled or expired link, and for one with no planned time.
 */
export async function interviewEventForToken(db: Db, token: string, base: string, now = new Date()): Promise<InterviewEvent | undefined> {
  const c = await findByToken(db, token);
  if (!c || c.deletedAt || c.cancelledAt || c.tokenExpiresAt.getTime() <= now.getTime()) return undefined;
  const start = interviewStart(c);
  if (!start) return undefined;
  const [job] = await db.select().from(jobs).where(eq(jobs.id, c.jobId));
  if (!job) return undefined;
  const [cfg] = await db.select({ agencyName: settings.agencyName }).from(settings).where(eq(settings.id, 1));
  const link = `${base}/i/${token}`;
  const meetingUrl = /^https:\/\/\S+$/.test(c.meetingRef ?? "") ? c.meetingRef : null;
  const minutes = c.kind === "meeting" ? job.lengthMinutes : Math.round(((await loadSessionJob(db, job, c)).lengthMinutes * c.timeFactor) / 100);
  const text = invitationText({
    agencyName: cfg?.agencyName ?? "Interviewer",
    jobTitle: job.title,
    link,
    minutes,
    invite: c.kind === "meeting" && c.meetingProvider ? { kind: "meeting", providerLabel: MEETING_LABELS[c.meetingProvider], meetingUrl } : { kind: "ai" },
  });
  return {
    uid: `${c.id}@${new URL(base).hostname}`,
    sequence: Math.floor((c.linkIssuedAt ?? c.createdAt).getTime() / 1000),
    start,
    end: new Date(start.getTime() + (minutes + 5) * 60_000),
    title: text.title,
    description: text.description,
    url: text.joinUrl,
  };
}
