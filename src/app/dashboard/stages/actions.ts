"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { loadSettings } from "@/lib/settings";
import { appUrl, interviewsEnabled, inviteTtlDays, isProduction } from "@/lib/env";
import { activeCalendar, invitationText, sendInvitation } from "@/lib/meetings/calendar";
import { currentOrganizer } from "@/lib/meetings/lark-identity";
import { canDecide } from "@/lib/review/ledger";
import { decide, type DecideEvent } from "@/lib/stages/decide";
import { inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { saveJobPlan } from "@/lib/stages/job-plan";
import { issueStageLink } from "@/lib/stages/links";
import { cancelStageRow, rescheduleStageRow } from "@/lib/stages/schedule";
import type { DecideOpts, InviteApplicantInput, InviteApplicantResult, SendNextLinkResult, SendVia, StageDef, StageMode, StageResult } from "@/lib/stages/types";

const REFUSED = "You can't do that on this stage.";
const NO_APP_URL = "Set APP_URL to this site's public address before creating links.";

/** Reads a bare note string or a DecideOpts object; any other value gives no options. */
function parseDecideOpts(noteOrOpts: unknown): DecideOpts {
  if (typeof noteOrOpts === "string") return { note: noteOrOpts.slice(0, 2000) };
  if (!noteOrOpts || typeof noteOrOpts !== "object") return {};
  const o = noteOrOpts as Record<string, unknown>;
  return { note: typeof o.note === "string" ? o.note.slice(0, 2000) : undefined, confirmed: o.confirmed === true, acknowledged: o.acknowledged === true };
}

async function appendNote(db: Db, candidateId: string, note: string): Promise<void> {
  const [row] = await db.select({ note: candidates.note }).from(candidates).where(eq(candidates.id, candidateId));
  await db.update(candidates).set({ note: row?.note ? `${row.note}\n${note}` : note }).where(and(eq(candidates.id, candidateId), isNull(candidates.deletedAt)));
}

async function recordDecision(event: DecideEvent, candidateId: string, noteOrOpts: unknown): Promise<StageResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const id = String(candidateId);
  const opts = { ...parseDecideOpts(noteOrOpts), userId: who.userId };
  const result = await decide(db, id, event, who.email, opts);
  if (!result.ok) return { ok: false, error: result.error };
  const note = opts.note?.trim();
  if (note) await appendNote(db, id, note);
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result.nextCandidateId ? { ok: true, nextCandidateId: result.nextCandidateId } : { ok: true };
}

export const advanceStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => recordDecision("recruiter_advance", candidateId, noteOrOpts);
export const holdStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => recordDecision("recruiter_hold", candidateId, noteOrOpts);
/** On a multi-stage application the server accepts a reject only with `confirmed: true`. */
export const rejectStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => recordDecision("recruiter_reject", candidateId, noteOrOpts);
export const shortlistStage = async (candidateId: string, noteOrOpts?: string | DecideOpts): Promise<StageResult> => recordDecision("recruiter_shortlist", candidateId, noteOrOpts);

/** APP_URL, else outside production the request's own host. */
async function baseUrl(): Promise<string | null> {
  const configured = appUrl();
  if (configured) return configured;
  if (isProduction()) return null;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/** Whether this recruiter may act on this stage. A blind rater may not. An unknown id passes, so the action answers "not found". */
async function mayAct(db: Db, who: { email: string; userId?: string | null }, candidateId: string): Promise<boolean> {
  const [row] = await db.select({ id: candidates.id, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.id, candidateId));
  if (!row) return true;
  return (await canDecide(db, { email: who.email, userId: who.userId ?? null }, row)).ok;
}

async function actOnStage(candidateId: string, act: (db: Db, id: string, actor: string) => Promise<StageResult>): Promise<StageResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const id = String(candidateId);
  if (!(await mayAct(db, who, id))) return { ok: false, error: REFUSED };
  const result = await act(db, id, who.email);
  if (result.ok) revalidatePath(`/dashboard/candidates/${candidateId}`);
  return result;
}

type StageForInvite = { id: string; name: string; email: string; jobId: string; openAt: Date | null; stageIndex: number; timeFactor: number };

/** Sends the stage link as a calendar invitation for the stage's own window. */
async function inviteByCalendar(db: Db, stage: StageForInvite | undefined, link: string, actor: string): Promise<NonNullable<SendNextLinkResult["calendar"]>> {
  const noStart = { ok: false, message: "This stage has no start time, so no calendar invitation was sent. Send the link yourself." };
  if (!stage?.openAt) return noStart;
  const [job] = await db.select({ title: jobs.title, lengthMinutes: jobs.lengthMinutes, stages: jobs.stages }).from(jobs).where(eq(jobs.id, stage.jobId));
  if (!job) return noStart;
  const cfg = await loadSettings(db, "agencyName", "calendarProvider");
  const provider = activeCalendar(cfg?.calendarProvider);
  if (!provider) return { ok: false, message: "No calendar is connected (see Settings). Send the link yourself." };
  const minutes = Math.round(((job.stages?.[stage.stageIndex]?.lengthMin ?? job.lengthMinutes) * stage.timeFactor) / 100);
  const start = stage.openAt;
  const text = invitationText({ agencyName: cfg?.agencyName ?? "Interviewer", jobTitle: job.title, link, minutes, invite: { kind: "ai" } });
  const sent = await sendInvitation(db, { provider, candidate: stage, text, when: { start, end: new Date(start.getTime() + (minutes + 5) * 60_000), timeZone: "UTC" }, actor, organizer: await currentOrganizer(provider) });
  return sent.ok ? { ok: true, message: "Calendar invitation sent." } : { ok: false, message: sent.error };
}

/**
 * Hands the recruiter the link of an open stage, once. A second call says "already issued". Never returns a link for a
 * planned, cancelled, rejected or expired stage.
 */
export async function sendNextLink(candidateId: string, opts?: { via?: SendVia }): Promise<SendNextLinkResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const id = String(candidateId);
  if (!(await mayAct(db, who, id))) return { ok: false, error: REFUSED };
  const base = await baseUrl();
  if (!base) return { ok: false, error: NO_APP_URL };
  const issued = await issueStageLink(db, id, { ttlDays: inviteTtlDays() });
  if (!issued.ok) return { ok: false, error: issued.error };
  const [stage] = await db
    .select({ id: candidates.id, name: candidates.name, email: candidates.email, jobId: candidates.jobId, openAt: candidates.openAt, stageIndex: candidates.stageIndex, timeFactor: candidates.timeFactor })
    .from(candidates)
    .where(eq(candidates.id, id));
  await audit(db, { actor: who.email, action: "invite_created", candidateId: id, jobId: stage?.jobId, detail: `stage link issued (${opts?.via ?? "link"})` });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  const link = `${base}/i/${issued.token}`;
  if (opts?.via !== "calendar") return { ok: true, link };
  return { ok: true, link, calendar: await inviteByCalendar(db, stage, link, who.email) };
}

export async function rescheduleStage(candidateId: string, openAt: number, closeAt: number): Promise<StageResult> {
  return actOnStage(candidateId, (db, id, actor) => rescheduleStageRow(db, id, Number(openAt), Number(closeAt), actor));
}

export async function cancelStage(candidateId: string): Promise<StageResult> {
  return actOnStage(candidateId, (db, id, actor) => cancelStageRow(db, id, actor));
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
  if (!base) return { ok: false, error: NO_APP_URL };
  const db = await getDb();
  const cfg = await loadSettings(db, "privacyContact", "calendarProvider");
  if (isProduction() && !cfg?.privacyContact) return { ok: false, error: "Add a contact for candidate data requests in Settings before inviting candidates." };
  const result = await inviteApplicantCore(db, String(jobId), input, { actor: who.email, base, organizer: await currentOrganizer(activeCalendar(cfg?.calendarProvider)) });
  if (result.ok) revalidatePath(`/dashboard/jobs/${jobId}`);
  return result;
}
