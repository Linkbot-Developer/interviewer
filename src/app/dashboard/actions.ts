"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { LOGO_MAX_BYTES, LOGO_TYPES, normalizeHex } from "@/lib/branding";
import { jobInput } from "@/lib/job-input";
import { getDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, reports, settings } from "@/lib/db/schema";
import { baseUrl } from "@/lib/base-url";
import { interviewsEnabled, inviteTtlDays, isProduction } from "@/lib/env";
import { generateGuide } from "@/lib/guide/generate";
import { allCompetencies } from "@/lib/guide/schema";
import { newId } from "@/lib/ids";
import { TIME_FACTORS, createInvite, generateToken, hashToken } from "@/lib/invite";
import { MAX_EXPIRY_DAYS, parseTiming, timingInputSchema, type TimingInput } from "@/lib/timing";
import { deleteCandidateData, purgeExpired, recomputeRetention } from "@/lib/retention";
import { firstRatingRefusal, saveRating } from "@/lib/review/ledger";
import { activeCalendar, activeEvents, invitationText, meetingInvite, sendInvitation, updateInvitations } from "@/lib/meetings/calendar";
import { currentOrganizer } from "@/lib/meetings/lark-identity";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { loadSessionGuide, loadSessionJob } from "@/lib/stages/guide";
import { decide, decideEventFor } from "@/lib/stages/decide";
import { MEETING_PROVIDERS } from "@/lib/meetings/transcripts";
import type { MeetingProvider } from "@/lib/meetings/transcript-types";
import { loadRetentionDays, loadSettings } from "@/lib/settings";
import { planForNewJob } from "@/lib/stages/job-plan";
import { isMultiStage, regenerableSql, sessionUsableSql, stageTokenExpiry } from "@/lib/stages/links";
import { DAY_MS } from "@/lib/time-units";

const NO_BASE_URL = "Set APP_URL to this site's public address before creating links.";

export async function createJob(_prev: { error: string } | null, formData: FormData): Promise<{ error: string }> {
  const who = await requireRecruiter();
  const parsed = jobInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };

  const { guide, source } = await generateGuide(parsed.data);
  const db = await getDb();
  const id = newId();
  const now = new Date();
  const plan = planForNewJob(guide, formData.get("stageMode"), formData.get("stagePreset"));
  await db.insert(jobs).values({ id, ...parsed.data, guide, guideSource: source, ...plan, createdAt: now, updatedAt: now });
  await audit(db, { actor: who.email, action: "job_created", jobId: id, detail: `guide source: ${source}` });
  redirect(`/dashboard/jobs/${id}`);
}

const inviteInput = z.object({
  name: z.string().trim().min(2, "Enter the candidate's name").max(120),
  email: z.email("Enter a valid email").max(200),
  timeFactor: z.coerce.number().refine((n) => (TIME_FACTORS as readonly number[]).includes(n), "Pick a time allowance from the list").default(100),
  kind: z.enum(["ai", "meeting"]).default("ai"),
  meetingProvider: z.enum(["lark", "microsoft", "google", "zoom"]).optional(),
  meetingRef: z.string().trim().max(2000).optional(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  timeZone: z.string().trim().max(64).optional(),
  sendInvitation: z.boolean().default(false),
  timing: timingInputSchema.optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});

type CalendarOutcome = { ok: boolean; message: string };

export type InviteResult =
  | { ok: true; link: string; name: string; expiresAt: number; calendar?: CalendarOutcome; duplicateOf?: string[] }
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

export async function createInviteAction(jobId: string, input: { name: string; email: string; timeFactor?: number; kind?: "ai" | "meeting"; meetingProvider?: MeetingProvider; meetingRef?: string; startsAt?: string; timeZone?: string; sendInvitation?: boolean; timing?: TimingInput; expiresAt?: string }): Promise<InviteResult> {
  const who = await requireRecruiter();
  const parsed = inviteInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || job.status !== "published") return { ok: false, error: "Publish the interview guide before inviting candidates." };
  if (job.archivedAt) return { ok: false, error: "This job is archived. Restore it to invite candidates." };
  if (!interviewsEnabled()) return { ok: false, error: "No AI model is configured, so interviews are switched off. Set ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY." };
  const base = await baseUrl();
  if (!base) return { ok: false, error: NO_BASE_URL };

  const cfg = await loadSettings(db, "privacyContact", "transcriptProviders", "retentionDays", "calendarProvider", "agencyName");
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
  const now = new Date();
  const expiresAt = d.expiresAt ? new Date(d.expiresAt) : undefined;
  if (expiresAt && expiresAt.getTime() <= now.getTime()) return { ok: false, error: "The link's expiry must be in the future." };
  if (expiresAt && expiresAt.getTime() > now.getTime() + MAX_EXPIRY_DAYS * DAY_MS) return { ok: false, error: `The link can stay open for at most ${MAX_EXPIRY_DAYS} days.` };
  const timing = meeting ? undefined : parseTiming(d.timing, { now, expiresAt: expiresAt ?? new Date(now.getTime() + inviteTtlDays() * DAY_MS), minutes: Math.round((job.lengthMinutes * d.timeFactor) / 100) });
  if (timing && "error" in timing) return { ok: false, error: timing.error };
  const { candidate, token, duplicateOf } = await createInvite(db, { jobId, name: d.name, email: d.email, timeFactor: d.timeFactor, meeting, scheduledAt: startsAt, timing, expiresAt, ttlDays: inviteTtlDays(), retentionDays: cfg?.retentionDays ?? 30 });
  await audit(db, { actor: who.email, action: "invite_created", candidateId: candidate.id, jobId });
  const link = `${base}/i/${token}`;
  let calendar: CalendarOutcome | undefined;
  const provider = activeCalendar(cfg?.calendarProvider);
  if (meeting && d.sendInvitation && startsAt) {
    if (!provider) {
      calendar = { ok: false, message: "No calendar is connected (see Settings). Send the link yourself." };
    } else {
      const minutes = job.lengthMinutes;
      const text = invitationText({ agencyName: cfg?.agencyName ?? "Interviewer", jobTitle: job.title, link, minutes, invite: meetingInvite(MEETING_LABELS[meeting.provider], meeting.ref) });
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
  if (!base) return { ok: false, error: NO_BASE_URL };
  const cfg = await loadSettings(db, "retentionDays", "agencyName");
  const token = generateToken();
  const issuedAt = new Date();
  const [cur] = await db.select({ closeAt: candidates.closeAt, applicationId: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId));
  const expires = stageTokenExpiry(issuedAt, inviteTtlDays(), cur?.closeAt ?? null);
  const multi = await isMultiStage(db, { applicationId: cur?.applicationId ?? null });
  const [row] = await db
    .update(candidates)
    .set({ tokenHash: hashToken(token), tokenExpiresAt: expires, linkIssuedAt: issuedAt, ...(multi ? {} : { purgeAfter: new Date(expires.getTime() + (cfg?.retentionDays ?? 30) * DAY_MS) }) })
    .where(and(eq(candidates.id, candidateId), regenerableSql(issuedAt)))
    .returning();
  if (!row) return { ok: false, error: "Only unused invites can get a new link." };
  if (multi && row.applicationId) await recomputeRetention(db, row.applicationId, issuedAt);
  await audit(db, { actor: who.email, action: "invite_created", candidateId, jobId: row.jobId, detail: "link regenerated" });
  const link = `${base}/i/${token}`;
  let calendar: CalendarOutcome | undefined;
  if ((await activeEvents(db, candidateId)).length > 0) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, row.jobId));
    const lengthMinutes = job ? (await loadSessionJob(db, job, row)).lengthMinutes : 30;
    const text = invitationText({
      agencyName: cfg?.agencyName ?? "Interviewer",
      jobTitle: job?.title ?? "Interview",
      link,
      minutes: Math.round((lengthMinutes * row.timeFactor) / 100),
      invite: row.kind === "meeting" && row.meetingProvider ? meetingInvite(MEETING_LABELS[row.meetingProvider], row.meetingRef) : { kind: "ai" },
    });
    const errors = await updateInvitations(db, row, text, who.email);
    calendar = errors.length ? { ok: false, message: `${errors.join(" ")} Send the new link yourself.` } : { ok: true, message: "The calendar invitation now carries the new link." };
  }
  revalidatePath(`/dashboard/jobs/${row.jobId}`);
  return { ok: true, link, name: row.name, expiresAt: expires.getTime(), calendar };
}

/** Issues a new link for an AI interview that was cut short. The saved transcript and progress are kept. */
export async function reopenInterviewAction(candidateId: string): Promise<InviteResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const base = await baseUrl();
  if (!base) return { ok: false, error: NO_BASE_URL };
  const [current] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!current || current.deletedAt) return { ok: false, error: "Candidate not found." };
  if (current.cancelledAt) return { ok: false, error: "This stage was cancelled. A cancelled stage cannot be reopened." };
  if (current.kind === "meeting") return { ok: false, error: "A meeting interview cannot be reopened. Import its transcript again instead." };
  if (current.status === "invited") return { ok: false, error: "This invite has not been used. Create a new link instead." };
  if (current.state?.done || current.endedReason === "completed") return { ok: false, error: "This interview ran to its end and cannot be reopened." };
  if (current.decision) return { ok: false, error: "Clear your decision before reopening the interview." };
  if (current.closeAt && current.closeAt.getTime() <= Date.now()) return { ok: false, error: "The window for this stage has closed. Reschedule the stage first, then reopen it." };

  const retentionDays = await loadRetentionDays(db);
  const token = generateToken();
  const now = new Date();
  const expires = new Date(now.getTime() + inviteTtlDays() * DAY_MS);
  const multi = await isMultiStage(db, current);
  const [row] = await db
    .update(candidates)
    .set({
      tokenHash: hashToken(token),
      tokenExpiresAt: expires,
      tokenConsumedAt: null,
      sessionHash: null,
      status: "invited",
      completedAt: current.completedAt ?? current.lastSeenAt ?? now,
      turnStartedAt: null,
      reportStatus: "none",
      reportError: null,
      reopenedCount: sql`${candidates.reopenedCount} + 1`,
      ...(multi ? {} : { purgeAfter: new Date(expires.getTime() + retentionDays * DAY_MS) }),
    })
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

/** Sets or clears the decision of a single-session application. A multi-stage application is refused. */
export async function setDecision(candidateId: string, decision: "shortlist" | "hold" | "reject" | null) {
  const who = await requireRecruiter();
  if (decision !== null && !["shortlist", "hold", "reject"].includes(decision)) return;
  const db = await getDb();
  const [row] = await db.select({ applicationId: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId));
  if (row?.applicationId) {
    const [a] = await db.select({ stages: applications.stages }).from(applications).where(eq(applications.id, row.applicationId));
    if ((a?.stages?.length ?? 1) > 1) return;
  }
  const by = { userId: who.userId };
  const result = decision === null
    ? await decide(db, candidateId, "recruiter_clear_decision", who.email, by)
    : await decide(db, candidateId, decideEventFor(decision), who.email, { ...by, replace: true });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result.ok ? { ok: true as const } : { ok: false as const, reason: result.reason, error: result.error };
}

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

/** The rating form's action (formData key `score`). `trySetReviewerScore` does the same and returns the outcome. */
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
  const refusal = await firstRatingRefusal(db, row, rater);
  if (refusal) return { ok: false, error: refusal };
  const next = { ...(row.reviewerScores ?? {}) };
  if (score === null) delete next[competencyId];
  else next[competencyId] = score;
  await saveRating(db, { candidate: row, competencyId, score, rater, role: "first", legacyScores: next });
  await audit(db, { actor: who.email, action: "reviewer_score_set", candidateId, jobId: row.jobId, detail: competencyId });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return { ok: true };
}

export async function deleteCandidate(candidateId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [row] = await db.select({ jobId: candidates.jobId }).from(candidates).where(eq(candidates.id, candidateId));
  await deleteCandidateData(db, candidateId, who.email, "deleted by recruiter");
  redirect(row ? `/dashboard/jobs/${row.jobId}` : "/dashboard");
}

/** The image type read from the file's own signature bytes. */
function imageType(bytes: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.subarray(0, 8).toString("hex").startsWith("89504e470d0a1a0a")) return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/**
 * Saves the settings together with every existing deletion date that is later than the shorter period allows, and
 * returns how many interviews now get deleted earlier.
 */
async function saveWithShorterRetention(db: Db, patch: Partial<typeof settings.$inferInsert>, retentionDays: number): Promise<number> {
  const base = sql`(CASE WHEN ${candidates.status} = 'completed' AND ${candidates.completedAt} IS NOT NULL THEN ${candidates.completedAt} ELSE ${candidates.tokenExpiresAt} END)`;
  const newDate = sql`(${base} + ${retentionDays * DAY_MS})`;
  const [, shortened] = await db.batch([
    db.update(settings).set(patch).where(eq(settings.id, 1)),
    db
      .update(candidates)
      .set({ purgeAfter: sql`${newDate}` })
      .where(
        and(
          isNull(candidates.deletedAt),
          sql`(${candidates.purgeAfter} IS NULL OR ${candidates.purgeAfter} > ${newDate})`,
          sql`NOT EXISTS (SELECT 1 FROM applications a WHERE a.id = ${candidates.applicationId} AND a.stages IS NOT NULL AND json_array_length(a.stages) > 1)`,
        ),
      )
      .returning({ id: candidates.id }),
  ]);
  let moved = shortened.length;
  const multi = await db
    .select({ id: applications.id, purgeAfter: applications.purgeAfter })
    .from(applications)
    .where(and(isNull(applications.deletedAt), sql`${applications.stages} IS NOT NULL AND json_array_length(${applications.stages}) > 1`));
  for (const a of multi) {
    const after = await recomputeRetention(db, a.id, new Date(), { onlyLower: true });
    if (after !== null && (a.purgeAfter?.getTime() ?? Infinity) > after) moved++;
  }
  return moved;
}

function settingsSavedMessage(before: number | undefined, retentionDays: number, moved: number): string {
  if (before !== undefined && retentionDays < before) {
    return moved > 0
      ? `Settings saved. ${moved} existing interview${moved === 1 ? "" : "s"} will now be deleted earlier, to match the shorter retention period.`
      : "Settings saved. No existing interview was due for deletion later than the new retention period.";
  }
  if (before !== undefined && retentionDays > before) return "Settings saved. Existing interviews keep their deletion dates; the longer retention period applies to interviews completed from now on.";
  return "Settings saved.";
}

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
    const actual = imageType(bytes);
    if (!actual) return { ok: false, message: "That file is not a valid PNG, JPEG or WebP image." };
    patch.logo = `data:${actual};base64,${bytes.toString("base64")}`;
  }
  if (formData.get("removeLogo") === "on") patch.logo = null;

  const before = (await loadSettings(db, "retentionDays"))?.retentionDays;
  let moved = 0;
  if (before !== undefined && retentionDays < before) moved = await saveWithShorterRetention(db, patch, retentionDays);
  else await db.update(settings).set(patch).where(eq(settings.id, 1));
  await audit(db, { actor: who.email, action: "settings_updated", detail: `retention ${retentionDays} days` });
  revalidatePath("/dashboard", "layout");
  return { ok: true, message: settingsSavedMessage(before, retentionDays, moved) };
}

export async function runPurge(): Promise<void> {
  const who = await requireRecruiter();
  await purgeExpired(await getDb(), who.email);
  revalidatePath("/dashboard", "layout");
}

/** Sets the meeting link and the transcript source of a meeting interview. */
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

/** Saves which calendar sends invitations and which platforms may have transcripts imported. */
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
