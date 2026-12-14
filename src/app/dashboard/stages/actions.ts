"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { canDecide } from "@/lib/review/ledger";
import { headers } from "next/headers";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates, jobs, settings } from "@/lib/db/schema";
import { activeCalendar, invitationText, sendInvitation } from "@/lib/meetings/calendar";
import { currentOrganizer } from "@/lib/meetings/lark-identity";
import { appUrl, interviewsEnabled, inviteTtlDays, isProduction } from "@/lib/env";
import { inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { saveJobPlan } from "@/lib/stages/job-plan";
import { decide, type DecideEvent } from "@/lib/stages/decide";
import { issueStageLink } from "@/lib/stages/links";
import { cancelStageRow, rescheduleStageRow } from "@/lib/stages/schedule";
import type { DecideOpts, InviteApplicantInput, InviteApplicantResult, SendNextLinkResult, SendVia, StageDef, StageMode, StageResult } from "@/lib/stages/types";

// Server actions for stage decisions and scheduling. Signatures are final (ui-interface.md); bodies are filled in by later steps of b1.
// Every action needs a signed-in recruiter and returns { ok, error? }; none of them ever throws for bad input.

const notYet: StageResult = { ok: false, error: "This action is not available yet." };

/** The shape in ui-interface.md is a bare note string; the options object adds `confirmed` and `acknowledged`. Anything else is ignored. */
function optsOf(noteOrOpts: unknown): DecideOpts {
  if (typeof noteOrOpts === "string") return { note: noteOrOpts.slice(0, 2000) };
  if (!noteOrOpts || typeof noteOrOpts !== "object") return {};
  const o = noteOrOpts as Record<string, unknown>;
  return { note: typeof o.note === "string" ? o.note.slice(0, 2000) : undefined, confirmed: o.confirmed === true, acknowledged: o.acknowledged === true };
}

async function run(event: DecideEvent, candidateId: string, noteOrOpts: unknown): Promise<StageResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const opts = { ...optsOf(noteOrOpts), userId: who.userId };
  const result = await decide(db, String(candidateId), event, who.email, opts);
  if (!result.ok) return { ok: false, error: result.error };
  // A note is the recruiter's own text on this candidate, added to the notes they already have.
  if (opts.note?.trim()) {
    const [row] = await db.select({ note: candidates.note }).from(candidates).where(eq(candidates.id, String(candidateId)));
    await db.update(candidates).set({ note: row?.note ? `${row.note}\n${opts.note.trim()}` : opts.note.trim() }).where(and(eq(candidates.id, String(candidateId)), isNull(candidates.deletedAt)));
  }
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result.nextCandidateId ? { ok: true, nextCandidateId: result.nextCandidateId } : { ok: true };
}

export const advanceStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => run("recruiter_advance", candidateId, noteOrOpts);
export const holdStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => run("recruiter_hold", candidateId, noteOrOpts);
/** On a multi-stage application the server accepts a reject only with `confirmed: true`. */
export const rejectStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => run("recruiter_reject", candidateId, noteOrOpts);
export const shortlistStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => run("recruiter_shortlist", candidateId, noteOrOpts);

/** Base URL for links. In production it must come from APP_URL, never from request headers (same rule as the invite action). */
async function baseUrl(): Promise<string | null> {
  const configured = appUrl();
  if (configured) return configured;
  if (isProduction()) return null;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/**
 * Hands the recruiter the link of an open stage, once. A second call says "already issued"; New link (regenerate) is the
 * explicit way to replace it. Never returns a link for a planned, cancelled, rejected or expired stage.
 */
/** Whether this recruiter may act on this stage at all (a blind rater may not; the refusal is one generic text). */
async function mayAct(db: Awaited<ReturnType<typeof getDb>>, who: { email: string; userId?: string | null }, candidateId: string): Promise<boolean> {
  const [row] = await db.select({ id: candidates.id, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.id, candidateId));
  if (!row) return true; // the action itself answers "not found"
  return (await canDecide(db, { email: who.email, userId: who.userId ?? null }, row)).ok;
}
const REFUSED = "You can't do that on this stage.";

export async function sendNextLink(candidateId: string, opts?: { via?: SendVia }): Promise<SendNextLinkResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  if (!(await mayAct(db, who, String(candidateId)))) return { ok: false, error: REFUSED };
  const base = await baseUrl();
  if (!base) return { ok: false, error: "Set APP_URL to this site's public address before creating links." };
  const issued = await issueStageLink(db, String(candidateId), { ttlDays: inviteTtlDays() });
  if (!issued.ok) return { ok: false, error: issued.error };
  const [row] = await db.select({ jobId: candidates.jobId }).from(candidates).where(eq(candidates.id, String(candidateId)));
  await audit(db, { actor: who.email, action: "invite_created", candidateId: String(candidateId), jobId: row?.jobId, detail: `stage link issued (${opts?.via ?? "link"})` });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  const link = `${base}/i/${issued.token}`;
  if (opts?.via !== "calendar") return { ok: true, link };

  // The link goes out as a calendar invitation for the stage's own window. A failure never loses the link.
  const [stage] = await db.select().from(candidates).where(eq(candidates.id, String(candidateId)));
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const [job] = stage ? await db.select().from(jobs).where(eq(jobs.id, stage.jobId)) : [];
  const provider = activeCalendar(cfg?.calendarProvider);
  if (!stage || !job || !stage.openAt) return { ok: true, link, calendar: { ok: false, message: "This stage has no start time, so no calendar invitation was sent. Send the link yourself." } };
  if (!provider) return { ok: true, link, calendar: { ok: false, message: "No calendar is connected (see Settings). Send the link yourself." } };
  const minutes = Math.round(((job.stages?.[stage.stageIndex]?.lengthMin ?? job.lengthMinutes) * stage.timeFactor) / 100);
  const start = stage.openAt;
  const text = invitationText({ agencyName: cfg?.agencyName ?? "Interviewer", jobTitle: job.title, link, minutes, invite: { kind: "ai" } });
  const sent = await sendInvitation(db, { provider, candidate: stage, text, when: { start, end: new Date(start.getTime() + (minutes + 5) * 60_000), timeZone: "UTC" }, actor: who.email, organizer: await currentOrganizer(provider) });
  return { ok: true, link, calendar: sent.ok ? { ok: true, message: "Calendar invitation sent." } : { ok: false, message: sent.error } };
}

export async function rescheduleStage(candidateId: string, openAt: number, closeAt: number): Promise<StageResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  if (!(await mayAct(db, who, String(candidateId)))) return { ok: false, error: REFUSED };
  const result = await rescheduleStageRow(db, String(candidateId), Number(openAt), Number(closeAt), who.email);
  if (result.ok) revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result;
}

export async function cancelStage(candidateId: string): Promise<StageResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  if (!(await mayAct(db, who, String(candidateId)))) return { ok: false, error: REFUSED };
  const result = await cancelStageRow(db, String(candidateId), who.email);
  if (result.ok) revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result;
}

/** A published job accepts a mode-only change; its plan stays locked. */
export async function saveJobStages(jobId: string, mode: StageMode, stages: StageDef[] | null): Promise<StageResult> {
  const who = await requireRecruiter();
  const result = await saveJobPlan(await getDb(), String(jobId), mode, stages, who.email);
  if (result.ok) revalidatePath(`/dashboard/jobs/${jobId}`);
  return result;
}

export async function inviteApplicant(jobId: string, input: InviteApplicantInput): Promise<InviteApplicantResult> {
  const who = await requireRecruiter();
  if (!interviewsEnabled()) return { ok: false, error: "No AI model is configured, so interviews are switched off. Set ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY." };
  const base = await baseUrl();
  if (!base) return { ok: false, error: "Set APP_URL to this site's public address before creating links." };
  const db = await getDb();
  const [cfg] = await db.select({ privacyContact: settings.privacyContact }).from(settings).where(eq(settings.id, 1));
  // Candidates are told who to ask about their data, so there has to be someone to ask.
  if (isProduction() && !cfg?.privacyContact) return { ok: false, error: "Add a contact for candidate data requests in Settings before inviting candidates." };
  const result = await inviteApplicantCore(db, String(jobId), input, { actor: who.email, base, organizer: await currentOrganizer(activeCalendar((await db.select().from(settings).where(eq(settings.id, 1)))[0]?.calendarProvider)) });
  if (result.ok) revalidatePath(`/dashboard/jobs/${jobId}`);
  return result;
}
