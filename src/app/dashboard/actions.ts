"use server";

import { and, count, eq, isNull, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { LANGUAGES, LENGTHS, LOGO_MAX_BYTES, LOGO_TYPES, SENIORITIES, normalizeHex } from "@/lib/branding";
import { getDb } from "@/lib/db";
import { applications, candidates, jobs, reports, settings } from "@/lib/db/schema";
import { appUrl, interviewsEnabled, inviteTtlDays, isProduction } from "@/lib/env";
import { generateGuide } from "@/lib/guide/generate";
import { allCompetencies, guideIssues, guideSchema } from "@/lib/guide/schema";
import { newId } from "@/lib/ids";
import { TIME_FACTORS, createInvite, generateToken, hashToken } from "@/lib/invite";
import { generateAndStoreReport } from "@/lib/report/generate";
import { deleteCandidateData, purgeExpired, recomputeRetention } from "@/lib/retention";
import { firstRatingRefusal, saveRating } from "@/lib/review/ledger";
import { activeCalendar, activeEvents, invitationText, sendInvitation, updateInvitations } from "@/lib/meetings/calendar";
import { currentOrganizer } from "@/lib/meetings/lark-identity";
import { importBlocked, importTranscript, MEETING_LABELS } from "@/lib/meetings/import";
import { loadSessionGuide, loadSessionJob } from "@/lib/stages/guide";
import { noticeVersionFor } from "@/lib/stages/notice";
import { decide, decideEventFor } from "@/lib/stages/decide";
import { TRANSCRIPT_SOURCES, MEETING_PROVIDERS } from "@/lib/meetings/transcripts";
import { parseTranscriptFile, speakersOf } from "@/lib/meetings/transcripts/parse";
import { TranscriptError, type MeetingProvider, type TranscriptSegment } from "@/lib/meetings/transcript-types";
import { logError } from "@/lib/log";
import { planForNewJob } from "@/lib/stages/job-plan";
import { importStageBlock, isMultiStage, regenerableSql, sessionUsableSql, stageTokenExpiry } from "@/lib/stages/links";

const DAY = 24 * 60 * 60 * 1000;

// ---------- jobs and guides ----------

const jobInput = z.object({
  title: z.string().trim().min(2, "Enter a job title").max(120),
  description: z.string().trim().min(30, "Paste the job description (at least a few sentences)").max(20000),
  seniority: z.enum(SENIORITIES),
  lengthMinutes: z.coerce.number().refine((n) => (LENGTHS as readonly number[]).includes(n), "Pick 15, 30 or 45 minutes"),
  language: z.enum(LANGUAGES.map((l) => l.code) as [string, ...string[]]),
});

export async function createJob(_prev: { error: string } | null, formData: FormData): Promise<{ error: string }> {
  const who = await requireRecruiter();
  const parsed = jobInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };

  const { guide, source } = await generateGuide(parsed.data);
  const db = await getDb();
  const id = newId();
  const now = new Date();
  // Optional form fields: how the rounds run (combined by default) and a stage preset applied to the generated guide.
  const plan = planForNewJob(guide, formData.get("stageMode"), formData.get("stagePreset"));
  await db.insert(jobs).values({ id, ...parsed.data, guide, guideSource: source, ...plan, createdAt: now, updatedAt: now });
  await audit(db, { actor: who.email, action: "job_created", jobId: id, detail: `guide source: ${source}` });
  redirect(`/dashboard/jobs/${id}`);
}

export async function saveGuide(jobId: string, guideInput: unknown, publish: boolean): Promise<{ ok: boolean; issues: string[] }> {
  const who = await requireRecruiter();
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return { ok: false, issues: ["Job not found."] };
  if (job.status === "published") return { ok: false, issues: ["A published guide is locked. Revert to draft to edit it."] };

  const parsed = guideSchema.safeParse(guideInput);
  if (!parsed.success) return { ok: false, issues: guideIssues(guideInput, job.lengthMinutes) };
  const issues = guideIssues(parsed.data, job.lengthMinutes);
  if (publish && issues.length > 0) return { ok: false, issues };

  await db
    .update(jobs)
    .set({ guide: parsed.data, status: publish ? "published" : "draft", updatedAt: new Date() })
    .where(eq(jobs.id, jobId));
  await audit(db, { actor: who.email, action: publish ? "guide_published" : "guide_saved", jobId });
  revalidatePath(`/dashboard/jobs/${jobId}`);
  return { ok: true, issues: publish ? [] : issues };
}

export async function unpublishJob(jobId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [used] = await db.select({ n: count() }).from(candidates).where(eq(candidates.jobId, jobId));
  if ((used?.n ?? 0) > 0) return; // candidates were invited against this guide; keep it fixed
  await db.update(jobs).set({ status: "draft", updatedAt: new Date() }).where(eq(jobs.id, jobId));
  await audit(db, { actor: who.email, action: "guide_unpublished", jobId });
  revalidatePath(`/dashboard/jobs/${jobId}`);
}

/**
 * Copies a job and its guide into a new draft. This is how a guide is corrected
 * after candidates were invited: the original stays fixed for them.
 */
export async function duplicateJob(jobId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return;
  const id = newId();
  const now = new Date();
  await db.insert(jobs).values({ ...job, id, title: `${job.title} (copy)`.slice(0, 120), status: "draft", archivedAt: null, createdAt: now, updatedAt: now });
  await audit(db, { actor: who.email, action: "job_created", jobId: id, detail: `copied from ${job.title}` });
  redirect(`/dashboard/jobs/${id}`);
}

// ---------- invites ----------

/** Base URL for invite links. In production it must come from APP_URL, never from request headers. */
async function baseUrl(): Promise<string | null> {
  const configured = appUrl();
  if (configured) return configured;
  if (isProduction()) return null;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

const inviteInput = z.object({
  name: z.string().trim().min(2, "Enter the candidate's name").max(120),
  email: z.email("Enter a valid email").max(200),
  allowText: z.boolean().default(false),
  timeFactor: z.coerce.number().refine((n) => (TIME_FACTORS as readonly number[]).includes(n), "Pick a time allowance from the list").default(100),
  kind: z.enum(["ai", "meeting"]).default("ai"),
  meetingProvider: z.enum(["lark", "microsoft", "google", "zoom"]).optional(),
  meetingRef: z.string().trim().max(2000).optional(),
  /** When the interview takes place, as an ISO instant; with a calendar configured, an invitation is sent. */
  startsAt: z.iso.datetime({ offset: true }).optional(),
  timeZone: z.string().trim().max(64).optional(),
  sendInvitation: z.boolean().default(false),
});

export type InviteResult =
  | { ok: true; link: string; name: string; expiresAt: number; /** Outcome of the calendar invitation, when one was asked for. */ calendar?: { ok: boolean; message: string }; /** Ids of live invites on this job with the same email: a warning, the invite was still created. */ duplicateOf?: string[] }
  | { ok: false; error: string };

const validZone = (tz: string | undefined) => {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

export async function createInviteAction(jobId: string, input: { name: string; email: string; timeFactor?: number; allowText?: boolean; kind?: "ai" | "meeting"; meetingProvider?: MeetingProvider; meetingRef?: string; startsAt?: string; timeZone?: string; sendInvitation?: boolean }): Promise<InviteResult> {
  const who = await requireRecruiter();
  const parsed = inviteInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || job.status !== "published") return { ok: false, error: "Publish the interview guide before inviting candidates." };
  if (!interviewsEnabled()) return { ok: false, error: "No AI model is configured, so interviews are switched off. Set ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY." };
  const base = await baseUrl();
  if (!base) return { ok: false, error: "Set APP_URL to this site's public address before creating links." };

  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  // Candidates are told who to ask about their data, so there has to be someone to ask.
  if (isProduction() && !cfg?.privacyContact) return { ok: false, error: "Add a contact for candidate data requests in Settings before inviting candidates." };
  const d = parsed.data;
  const startsAt = d.startsAt ? new Date(d.startsAt) : null;
  if (startsAt && startsAt.getTime() < Date.now() - 5 * 60 * 1000) return { ok: false, error: "The interview time is in the past." };
  if (d.sendInvitation && !startsAt) return { ok: false, error: "Pick a date and time to send a calendar invitation." };
  let meeting: { provider: MeetingProvider; ref: string | null; at: Date | null } | undefined;
  if (d.kind === "meeting") {
    if (!d.meetingProvider) return { ok: false, error: "Pick the meeting platform." };
    if (!(cfg?.transcriptProviders ?? []).includes(d.meetingProvider)) return { ok: false, error: `Transcript import for ${MEETING_LABELS[d.meetingProvider]} is switched off in Settings.` };
    meeting = { provider: d.meetingProvider, ref: d.meetingRef || null, at: startsAt };
  }
  const { candidate, token, duplicateOf } = await createInvite(db, { jobId, name: d.name, email: d.email, allowText: d.allowText, timeFactor: d.timeFactor, meeting, ttlDays: inviteTtlDays(), retentionDays: cfg?.retentionDays ?? 30 });
  // Action code only: extra time and typed answers are adjustments and stay out of the audit text.
  await audit(db, { actor: who.email, action: "invite_created", candidateId: candidate.id, jobId });
  const link = `${base}/i/${token}`;
  let calendar: { ok: boolean; message: string } | undefined;
  const provider = activeCalendar(cfg?.calendarProvider);
  if (d.sendInvitation && startsAt) {
    if (!provider) {
      calendar = { ok: false, message: "No calendar is connected (see Settings). Send the link yourself." };
    } else {
      // A stage session's invitation says the stage's length; any other session's says the job's, as before.
      const minutes = meeting ? job.lengthMinutes : Math.round(((await loadSessionJob(db, job, candidate)).lengthMinutes * candidate.timeFactor) / 100);
      const text = invitationText({ agencyName: cfg?.agencyName ?? "Interviewer", jobTitle: job.title, link, minutes, invite: meeting ? { kind: "meeting", providerLabel: MEETING_LABELS[meeting.provider], meetingUrl: /^https:\/\/\S+$/.test(meeting.ref ?? "") ? meeting.ref : null } : { kind: "ai" } });
      const sent = await sendInvitation(db, { provider, candidate, text, when: { start: startsAt, end: new Date(startsAt.getTime() + (minutes + 5) * 60 * 1000), timeZone: validZone(d.timeZone) }, actor: who.email, organizer: await currentOrganizer(provider) });
      calendar = sent.ok ? { ok: true, message: "Calendar invitation sent." } : { ok: false, message: sent.error };
    }
  }
  revalidatePath(`/dashboard/jobs/${jobId}`);
  return { ok: true, link, name: candidate.name, expiresAt: candidate.tokenExpiresAt.getTime(), calendar, duplicateOf };
}

/** Issues a fresh link for an invite that has not been used. The old link stops working. */
export async function regenerateInviteAction(candidateId: string): Promise<InviteResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const base = await baseUrl();
  if (!base) return { ok: false, error: "Set APP_URL to this site's public address before creating links." };
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const token = generateToken();
  const issuedAt = new Date();
  const [cur] = await db.select({ closeAt: candidates.closeAt }).from(candidates).where(eq(candidates.id, candidateId));
  // A stage link lives at least until its window closes plus a grace period.
  const expires = stageTokenExpiry(issuedAt, inviteTtlDays(), cur?.closeAt ?? null);
  const multi = await isMultiStage(db, { applicationId: (await db.select({ a: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId)))[0]?.a ?? null });
  const [row] = await db
    .update(candidates)
    // The deletion date moves with the link, so a renewed invite is not purged while it is still valid. In a multi-stage
    // application the one capped application date is recomputed instead (below), so renewing never pushes past the cap.
    .set({ tokenHash: hashToken(token), tokenExpiresAt: expires, linkIssuedAt: issuedAt, ...(multi ? {} : { purgeAfter: new Date(expires.getTime() + (cfg?.retentionDays ?? 30) * DAY) }) })
    // The one link predicate (design-v2 D3): not cancelled, application active, predecessor proceeded, window not past.
    .where(and(eq(candidates.id, candidateId), regenerableSql(issuedAt)))
    .returning();
  if (!row) return { ok: false, error: "Only unused invites can get a new link." };
  if (multi && row.applicationId) await recomputeRetention(db, row.applicationId, issuedAt);
  await audit(db, { actor: who.email, action: "invite_created", candidateId, jobId: row.jobId, detail: "link regenerated" });
  const link = `${base}/i/${token}`;
  // The old link in any calendar invitation is dead now: put the new one in.
  let calendar: { ok: boolean; message: string } | undefined;
  if ((await activeEvents(db, candidateId)).length > 0) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, row.jobId));
    const text = invitationText({
      agencyName: cfg?.agencyName ?? "Interviewer",
      jobTitle: job?.title ?? "Interview",
      link,
      minutes: Math.round((((job ? (await loadSessionJob(db, job, row)).lengthMinutes : null) ?? 30) * row.timeFactor) / 100),
      invite: row.kind === "meeting" && row.meetingProvider ? { kind: "meeting", providerLabel: MEETING_LABELS[row.meetingProvider], meetingUrl: /^https:\/\/\S+$/.test(row.meetingRef ?? "") ? row.meetingRef : null } : { kind: "ai" },
    });
    const errors = await updateInvitations(db, row, text, who.email);
    calendar = errors.length ? { ok: false, message: `${errors.join(" ")} Send the new link yourself.` } : { ok: true, message: "The calendar invitation now carries the new link." };
  }
  revalidatePath(`/dashboard/jobs/${row.jobId}`);
  return { ok: true, link, name: row.name, expiresAt: expires.getTime(), calendar };
}

/**
 * Lets a candidate continue an interview that was cut short: a lost link
 * session, a different browser, or a connection that stayed down too long.
 * Issues a new single-use link; the saved transcript and progress are kept.
 * Not available once the interview ran to its end.
 */
export async function reopenInterviewAction(candidateId: string): Promise<InviteResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const base = await baseUrl();
  if (!base) return { ok: false, error: "Set APP_URL to this site's public address before creating links." };
  const [current] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!current || current.deletedAt) return { ok: false, error: "Candidate not found." };
  if (current.cancelledAt) return { ok: false, error: "This stage was cancelled. A cancelled stage cannot be reopened." };
  if (current.kind === "meeting") return { ok: false, error: "A meeting interview cannot be reopened. Import its transcript again instead." };
  if (current.status === "invited") return { ok: false, error: "This invite has not been used. Create a new link instead." };
  if (current.state?.done || current.endedReason === "completed") return { ok: false, error: "This interview ran to its end and cannot be reopened." };
  if (current.decision) return { ok: false, error: "Clear your decision before reopening the interview." };
  if (current.closeAt && current.closeAt.getTime() <= Date.now()) return { ok: false, error: "The window for this stage has closed. Reschedule the stage first, then reopen it." };

  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const token = generateToken();
  const now = new Date();
  const expires = new Date(now.getTime() + inviteTtlDays() * DAY);
  const multi = await isMultiStage(db, current);
  const [row] = await db
    .update(candidates)
    .set({
      tokenHash: hashToken(token),
      tokenExpiresAt: expires,
      tokenConsumedAt: null,
      sessionHash: null,
      status: "invited",
      // Keeps the moment the candidate left, so the time away is not counted when they return.
      completedAt: current.completedAt ?? current.lastSeenAt ?? now,
      turnStartedAt: null,
      reportStatus: "none",
      reportError: null,
      reopenedCount: sql`${candidates.reopenedCount} + 1`,
      ...(multi ? {} : { purgeAfter: new Date(expires.getTime() + (cfg?.retentionDays ?? 30) * DAY) }),
    })
    // sessionUsableSql: not cancelled and the application is still active (a rejected application cannot be reopened).
    .where(and(eq(candidates.id, candidateId), eq(candidates.status, current.status), sessionUsableSql))
    .returning();
  if (!row) return { ok: false, error: "The interview changed while you were looking at it, or its application is closed. Reload and try again." };
  await db.delete(reports).where(eq(reports.candidateId, candidateId));
  if (multi && row.applicationId) await recomputeRetention(db, row.applicationId, now);
  await audit(db, { actor: who.email, action: "interview_reopened", candidateId, jobId: row.jobId, detail: `was ${current.status}${current.endedReason ? ` (${current.endedReason})` : ""}` });
  revalidatePath(`/dashboard/jobs/${row.jobId}`);
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return { ok: true, link: `${base}/i/${token}`, name: row.name, expiresAt: expires.getTime() };
}

// ---------- review: every outcome below is a recruiter's own click ----------

export async function setDecision(candidateId: string, decision: "shortlist" | "hold" | "reject" | null) {
  const who = await requireRecruiter();
  if (decision !== null && !["shortlist", "hold", "reject"].includes(decision)) return;
  const db = await getDb();
  // The one decision writer is stages/decide.ts. This legacy entry point serves single-session applications only: a
  // multi-stage application is decided with the stage actions (advance, hold, reject, shortlist), which carry the
  // confirmation and acknowledgement a multi-stage decision needs. It refuses silently, like every other bad call here.
  const [row] = await db.select({ applicationId: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId));
  if (row?.applicationId) {
    const [a] = await db.select({ stages: applications.stages }).from(applications).where(eq(applications.id, row.applicationId));
    if ((a?.stages?.length ?? 1) > 1) return;
  }
  const by = { userId: who.userId };
  // Clearing, setting and changing are each ONE conditional write. A change is a single batch (`replace`): the machine is asked
  // first, so a refused change keeps the old decision. The refusal is returned so the panel can show the real reason.
  const result = decision === null
    ? await decide(db, candidateId, "recruiter_clear_decision", who.email, by)
    : await decide(db, candidateId, decideEventFor(decision), who.email, { ...by, replace: true });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result.ok ? { ok: true as const } : { ok: false as const, reason: result.reason, error: result.error };
}

/**
 * A plain form action that redirects, so it works the same with and without JavaScript.
 * (A bound action passed through useActionState hung the server on a no-JavaScript post.)
 */
export async function saveNote(candidateId: string, formData: FormData) {
  const who = await requireRecruiter();
  const note = String(formData.get("note") ?? "").trim().slice(0, 5000);
  const db = await getDb();
  const [row] = await db
    .update(candidates)
    .set({ note: note || null })
    .where(and(eq(candidates.id, candidateId), isNull(candidates.deletedAt)))
    .returning();
  if (!row) return;
  await audit(db, { actor: who.email, action: "note_saved", candidateId, jobId: row.jobId });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  redirect(`/dashboard/candidates/${candidateId}?noted=${Date.now()}`);
}

/**
 * The rating form's action (formData key `score`). Returns nothing, as a form action must; the same
 * work with its outcome and refusal message is `trySetReviewerScore`.
 */
export async function setReviewerScore(candidateId: string, competencyId: string, formData: FormData): Promise<void> {
  await trySetReviewerScore(candidateId, competencyId, formData);
}

/** Saves one first-rater score and says whether it was saved, with the reason when it was refused. */
export async function trySetReviewerScore(candidateId: string, competencyId: string, formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const who = await requireRecruiter();
  const notSaved = { ok: false, error: "That rating could not be saved." };
  const raw = String(formData.get("score") ?? "");
  const score = raw === "" ? null : Number(raw);
  if (score !== null && (!Number.isInteger(score) || score < 1 || score > 5)) return notSaved;
  const db = await getDb();
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt || row.status !== "completed") return notSaved;
  const [job] = await db.select().from(jobs).where(eq(jobs.id, row.jobId));
  if (!job || !allCompetencies(await loadSessionGuide(db, job, row)).some((c) => c.id === competencyId)) return notSaved;
  const rater = { email: who.email, userId: who.userId ?? null };
  // Whoever gave the blind second rating cannot also rate this interview as a first rater, and nobody but
  // the first rater may rate a drawn interview here: it goes to the second-rating queue.
  const refusal = await firstRatingRefusal(db, row, rater);
  if (refusal) return { ok: false, error: refusal };
  const next = { ...(row.reviewerScores ?? {}) };
  if (score === null) delete next[competencyId];
  else next[competencyId] = score;
  // The ratings ledger gets a new row; the JSON copy that pages still read is refreshed in the same batch.
  await saveRating(db, { candidate: row, competencyId, score, rater, role: "first", legacyScores: next });
  // The competency id only: the score itself lives in the ledger, not in the audit log.
  await audit(db, { actor: who.email, action: "reviewer_score_set", candidateId, jobId: row.jobId, detail: competencyId });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return { ok: true };
}

/** A scorecard requested less than this long ago, and not finished, is taken as still being written. */
const REPORT_IN_PROGRESS_MS = 3 * 60 * 1000;

/**
 * Starts a new scorecard. While one is pending and was requested under three minutes ago the click is refused
 * (each run calls the model; a double click or a script would otherwise pay for it twice). After three minutes a
 * pending request counts as lost, the same limit retryReports uses, and a new run is allowed.
 * Returns undefined when it ran, so it still works as a plain form action.
 */
export async function regenerateReport(candidateId: string): Promise<{ ok: false; error: string } | undefined> {
  const who = await requireRecruiter();
  const db = await getDb();
  const [row] = await db.select({ reportStatus: candidates.reportStatus, reportRequestedAt: candidates.reportRequestedAt }).from(candidates).where(eq(candidates.id, candidateId));
  if (row?.reportStatus === "pending" && row.reportRequestedAt && Date.now() - row.reportRequestedAt.getTime() < REPORT_IN_PROGRESS_MS) {
    return { ok: false, error: "A scorecard is already being written. Try again in a few minutes." };
  }
  await generateAndStoreReport(candidateId, who.email);
  revalidatePath(`/dashboard/candidates/${candidateId}`);
}

export async function deleteCandidate(candidateId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [row] = await db.select({ jobId: candidates.jobId }).from(candidates).where(eq(candidates.id, candidateId));
  await deleteCandidateData(db, candidateId, who.email, "deleted by recruiter");
  redirect(row ? `/dashboard/jobs/${row.jobId}` : "/dashboard");
}

// ---------- settings ----------

export async function saveSettings(_prev: { message: string; ok: boolean } | null, formData: FormData): Promise<{ message: string; ok: boolean }> {
  const who = await requireRecruiter();
  const agencyName = String(formData.get("agencyName") ?? "").trim().slice(0, 80);
  const accent = normalizeHex(String(formData.get("accentColor") ?? ""));
  const retentionDays = Number(formData.get("retentionDays"));
  if (agencyName.length < 2) return { ok: false, message: "Enter the agency name." };
  if (!accent) return { ok: false, message: "Accent colour must be a hex value like #2F67E0." };
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) return { ok: false, message: "Retention must be between 1 and 365 days." };

  const db = await getDb();
  const privacyContact = String(formData.get("privacyContact") ?? "").trim().slice(0, 200);
  const patch: Partial<typeof settings.$inferInsert> = { agencyName, accentColor: accent, retentionDays, privacyContact: privacyContact || null, updatedAt: new Date() };

  const logo = formData.get("logo");
  if (logo instanceof File && logo.size > 0) {
    if (!LOGO_TYPES.includes(logo.type)) return { ok: false, message: "Logo must be a PNG, JPEG or WebP image." };
    if (logo.size > LOGO_MAX_BYTES) return { ok: false, message: "Logo must be 300 KB or smaller." };
    const bytes = Buffer.from(await logo.arrayBuffer());
    // The file has to be what it claims to be: the type is checked against the file's own signature.
    const actual = bytes.subarray(0, 8).toString("hex").startsWith("89504e470d0a1a0a")
      ? "image/png"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff"
        ? "image/jpeg"
        : bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
          ? "image/webp"
          : null;
    if (!actual) return { ok: false, message: "That file is not a valid PNG, JPEG or WebP image." };
    patch.logo = `data:${actual};base64,${bytes.toString("base64")}`;
  }
  if (formData.get("removeLogo") === "on") patch.logo = null;

  const [before] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
  const lowered = before !== undefined && retentionDays < before.retentionDays;
  let moved = 0;
  if (lowered) {
    // A shorter period also shortens the dates already set, in the same write as the setting, so no row is left
    // with a deletion date later than the notice now promises. Never later than before (a row already due sooner
    // keeps its date), and a raise never extends a date. The base is the one each date was computed from: the link
    // expiry for an interview not completed yet, the completion (or import) time once it is. Deleted rows have no date.
    const base = sql`(CASE WHEN ${candidates.status} = 'completed' AND ${candidates.completedAt} IS NOT NULL THEN ${candidates.completedAt} ELSE ${candidates.tokenExpiresAt} END)`;
    const newDate = sql`(${base} + ${retentionDays * DAY})`;
    const [, shortened] = await db.batch([
      db.update(settings).set(patch).where(eq(settings.id, 1)),
      db
        .update(candidates)
        .set({ purgeAfter: sql`${newDate}` })
        .where(
          and(
            isNull(candidates.deletedAt),
            sql`(${candidates.purgeAfter} IS NULL OR ${candidates.purgeAfter} > ${newDate})`,
            // A multi-stage application has one date for all its sessions; it moves through recomputeRetention below.
            sql`NOT EXISTS (SELECT 1 FROM applications a WHERE a.id = ${candidates.applicationId} AND a.stages IS NOT NULL AND json_array_length(a.stages) > 1)`,
          ),
        )
        .returning({ id: candidates.id }),
    ]);
    moved = shortened.length;
    const multi = await db.select({ id: applications.id }).from(applications).where(and(isNull(applications.deletedAt), sql`${applications.stages} IS NOT NULL AND json_array_length(${applications.stages}) > 1`));
    for (const a of multi) {
      const before = await db.select({ p: applications.purgeAfter }).from(applications).where(eq(applications.id, a.id));
      // Only ever earlier: a date already sooner stays.
      const after = await recomputeRetention(db, a.id, new Date(), { onlyLower: true });
      if (after !== null && (before[0]?.p?.getTime() ?? Infinity) > after) moved++;
    }
  } else {
    await db.update(settings).set(patch).where(eq(settings.id, 1));
  }
  await audit(db, { actor: who.email, action: "settings_updated", detail: `retention ${retentionDays} days` });
  revalidatePath("/dashboard", "layout");
  const raised = before !== undefined && retentionDays > before.retentionDays;
  const message = lowered
    ? moved > 0
      ? `Settings saved. ${moved} existing interview${moved === 1 ? "" : "s"} will now be deleted earlier, to match the shorter retention period.`
      : "Settings saved. No existing interview was due for deletion later than the new retention period."
    : raised
      ? "Settings saved. Existing interviews keep their deletion dates; the longer retention period applies to interviews completed from now on."
      : "Settings saved.";
  return { ok: true, message };
}

export async function runPurge(): Promise<void> {
  const who = await requireRecruiter();
  await purgeExpired(await getDb(), who.email);
  revalidatePath("/dashboard", "layout");
}

/** Allows (or stops allowing) typed answers for a candidate who has not started yet. Their existing link keeps working. */
export async function setAllowText(candidateId: string, allow: boolean) {
  const who = await requireRecruiter();
  if (typeof candidateId !== "string" || typeof allow !== "boolean") return;
  const db = await getDb();
  const [row] = await db
    .update(candidates)
    .set({ allowText: allow })
    .where(and(eq(candidates.id, candidateId), isNull(candidates.deletedAt), eq(candidates.status, "invited"), eq(candidates.kind, "ai"), isNull(candidates.startedAt)))
    .returning();
  if (!row) return;
  await audit(db, { actor: who.email, action: allow ? "typed_answers_allowed" : "typed_answers_disallowed", candidateId, jobId: row.jobId });
  revalidatePath(`/dashboard/jobs/${row.jobId}`);
}

// ---------- meeting interviews: transcript import (switched off per platform by default) ----------

async function enabledProviders(db: Awaited<ReturnType<typeof getDb>>): Promise<MeetingProvider[]> {
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  return (cfg?.transcriptProviders ?? []).filter((p): p is MeetingProvider => (MEETING_PROVIDERS as string[]).includes(p));
}

/** The recruiter adds or changes the meeting link after the invite was created. */
export async function setMeetingRef(candidateId: string, formData: FormData) {
  const who = await requireRecruiter();
  const ref = String(formData.get("meetingRef") ?? "").trim().slice(0, 2000);
  const transcriptRef = String(formData.get("transcriptRef") ?? "").trim().slice(0, 2000);
  const db = await getDb();
  const [row] = await db
    .update(candidates)
    .set({ meetingRef: ref || null, transcriptRef: transcriptRef || null })
    .where(and(eq(candidates.id, candidateId), eq(candidates.kind, "meeting"), isNull(candidates.deletedAt)))
    .returning({ jobId: candidates.jobId });
  if (!row) return;
  await audit(db, { actor: who.email, action: "settings_updated", candidateId, jobId: row.jobId, detail: "meeting link changed" });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
}

export type TranscriptPick = { source: "platform" } | { source: "file"; fileName: string; content: string };
export type TranscriptPreview =
  | {
      ok: true;
      speakers: { speaker: string; segments: number; words: number; sample: string }[];
      /** When the transcript's meeting started (platform fetches), ISO. */
      startedAt: string | null;
      note: string | null;
      /** Set when the transcript's meeting is far from the planned interview time: probably the wrong meeting. */
      mismatch: string | null;
    }
  | { ok: false; error: string };

// Server actions accept 1 MB by default, and the content is JSON-escaped on the way: stay well below.
const MAX_FILE_CHARS = 500_000;
const MISMATCH_MS = 3 * 60 * 60 * 1000;

async function loadSegments(candidateId: string, pick: TranscriptPick): Promise<{ ok: true; segments: TranscriptSegment[]; startedAt: Date | null; note: string | null; source: MeetingProvider | "file"; candidate: typeof candidates.$inferSelect; enabled: MeetingProvider[] } | { ok: false; error: string }> {
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate) return { ok: false, error: "Candidate not found." };
  const enabled = await enabledProviders(db);
  const blocked = importBlocked(candidate, enabled, await noticeVersionFor(db, candidate)) ?? (await importStageBlock(db, candidate));
  if (blocked) return { ok: false, error: blocked };
  try {
    if (pick.source === "file") {
      if (typeof pick.content !== "string" || pick.content.length > MAX_FILE_CHARS) return { ok: false, error: "The file is too large. Transcripts are text files under 500 KB." };
      return { ok: true, segments: parseTranscriptFile(String(pick.fileName ?? "transcript.txt").slice(0, 200), pick.content), startedAt: null, note: null, source: "file", candidate, enabled };
    }
    const provider = candidate.meetingProvider!;
    const sourceImpl = TRANSCRIPT_SOURCES[provider];
    const missing = sourceImpl.missing();
    if (missing.length) return { ok: false, error: `${sourceImpl.label} is not connected (missing ${missing.join(", ")}). Upload the transcript file instead.` };
    const ref = candidate.transcriptRef || candidate.meetingRef;
    if (!ref) return { ok: false, error: `Add the join link or the transcript source first (${sourceImpl.refHint}).` };
    const organizer = process.env.CALENDAR_ORGANIZER_EMAIL?.trim() || process.env.RECRUITER_EMAIL?.trim() || "";
    const got = await sourceImpl.fetch(ref, { organizerEmail: organizer, near: candidate.meetingAt });
    return { ok: true, segments: got.segments, startedAt: got.startedAt, note: got.note ?? null, source: provider, candidate, enabled };
  } catch (error) {
    if (error instanceof TranscriptError) return { ok: false, error: error.message };
    logError("transcript.fetch", error);
    return { ok: false, error: "The transcript could not be fetched. Try again, or upload the transcript file." };
  }
}

/** Step 1: fetch or parse the transcript and list its speakers, so the recruiter can say which one is the candidate. Nothing is stored. */
export async function previewTranscript(candidateId: string, pick: TranscriptPick): Promise<TranscriptPreview> {
  await requireRecruiter();
  const loaded = await loadSegments(candidateId, pick);
  if (!loaded.ok) return loaded;
  if (loaded.segments.length === 0) return { ok: false, error: "The transcript is empty." };
  const planned = loaded.candidate.meetingAt;
  const mismatch =
    planned && loaded.startedAt && Math.abs(planned.getTime() - loaded.startedAt.getTime()) > MISMATCH_MS
      ? "This transcript is from a meeting at a different time than the one planned for this candidate. It may be another interview in the same room or meeting link: check before importing."
      : null;
  return { ok: true, speakers: speakersOf(loaded.segments), startedAt: loaded.startedAt?.toISOString() ?? null, note: loaded.note, mismatch };
}

/** Step 2: import it with the chosen candidate speaker, then the scorecard is drafted as for any interview. */
export async function importTranscriptAction(candidateId: string, pick: TranscriptPick, candidateSpeaker: string): Promise<{ ok: boolean; message: string }> {
  const who = await requireRecruiter();
  const loaded = await loadSegments(candidateId, pick);
  const db = await getDb();
  if (!loaded.ok) {
    await audit(db, { actor: who.email, action: "transcript_import_failed", candidateId, detail: loaded.error.slice(0, 200) });
    return { ok: false, message: loaded.error };
  }
  const result = await importTranscript(db, { candidate: loaded.candidate, segments: loaded.segments, candidateSpeaker: String(candidateSpeaker).slice(0, 200), source: loaded.source, enabled: loaded.enabled, actor: who.email });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath(`/dashboard/jobs/${loaded.candidate.jobId}`);
  return result.ok ? { ok: true, message: `Imported ${result.candidateTurns} answer(s) and ${result.interviewerTurns} interviewer turn(s). The scorecard is being drafted.` } : { ok: false, message: result.error };
}

/** Settings: which calendar sends invitations, and which platforms may have transcripts imported. */
export async function saveIntegrations(_prev: { message: string; ok: boolean } | null, formData: FormData): Promise<{ message: string; ok: boolean }> {
  const who = await requireRecruiter();
  const cal = String(formData.get("calendarProvider") ?? "");
  const calendarProvider = cal === "lark" || cal === "google" || cal === "microsoft" ? cal : null;
  const transcriptProviders = MEETING_PROVIDERS.filter((p) => formData.get(`transcript_${p}`) === "on");
  const db = await getDb();
  await db.update(settings).set({ calendarProvider, transcriptProviders, updatedAt: new Date() }).where(eq(settings.id, 1));
  await audit(db, { actor: who.email, action: "settings_updated", detail: `calendar: ${calendarProvider ?? "none"}; transcript import: ${transcriptProviders.join(", ") || "off"}` });
  revalidatePath("/dashboard/settings");
  return { ok: true, message: "Saved." };
}
