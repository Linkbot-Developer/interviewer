import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db";
import { applications, candidates, jobs, settings } from "@/lib/db/schema";
import { inviteTtlDays } from "@/lib/env";
import { newId } from "@/lib/ids";
import { generateToken, hashToken, TIME_FACTORS } from "@/lib/invite";
import { activeCalendar, invitationText, meetingInvite, sendInvitation } from "@/lib/meetings/calendar";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { Guide } from "@/lib/guide/schema";
import { stageTokenExpiry } from "./links";
import { stagesMaxRetentionDays } from "@/lib/retention";
import { validateStagePlan } from "./presets";
import { isKnownTimeZone } from "./time";
import type { InviteApplicantInput, InviteApplicantResult, StageDef, StageMode, StageWindow } from "./types";
import { DAY_MS } from "@/lib/time-units";

const MAX_WINDOW_MS = 90 * DAY_MS;
const PAST_SLACK_MS = 5 * 60_000;
const UNKNOWN_TIME_ZONE = "That time zone is not recognised. Pick one from the list.";

type InviteApplicantContext = {
  actor: string;
  organizer?: { provider: "lark" | "google" | "microsoft"; id: string; name: string };
  base: string;
  now?: Date;
  ids?: () => string;
};

type WindowCheck = { ok: true; byStage: Map<string, StageWindow> } | { ok: false; error: string };

type MeetingSetting = NonNullable<InviteApplicantInput["meeting"]>[number];

type Built = { row: typeof candidates.$inferInsert; token: string; stage: StageDef | null; issued: boolean };

type CalendarNote = { ok: boolean; message: string };

/** Validates the windows of a scheduled application against its plan. Every time is UTC milliseconds. */
export function checkWindows(plan: StageDef[], windows: StageWindow[] | undefined, timeZone: string | undefined, now: Date): WindowCheck {
  if (timeZone !== undefined && !isKnownTimeZone(timeZone)) return { ok: false, error: UNKNOWN_TIME_ZONE };
  if (!windows || windows.length === 0) return { ok: false, error: "Set a start window for every stage." };
  const byStage = new Map<string, StageWindow>();
  for (const w of windows) {
    if (!plan.some((s) => s.id === w.stageId)) return { ok: false, error: "A window names a stage that is not in the plan." };
    if (byStage.has(w.stageId)) return { ok: false, error: "A stage has two windows." };
    if (!Number.isSafeInteger(w.openAt) || !Number.isSafeInteger(w.closeAt)) return { ok: false, error: "Window times must be exact moments." };
    byStage.set(w.stageId, w);
  }
  let previousClose = -Infinity;
  for (const stage of plan) {
    const w = byStage.get(stage.id);
    if (!w) return { ok: false, error: `Set a start window for "${stage.title}".` };
    if (w.closeAt <= w.openAt) return { ok: false, error: `"${stage.title}" must close after it opens.` };
    if (w.closeAt - w.openAt > MAX_WINDOW_MS) return { ok: false, error: `"${stage.title}" is open for more than 90 days.` };
    if (w.closeAt <= now.getTime()) return { ok: false, error: `"${stage.title}" ends in the past.` };
    if (w.openAt < now.getTime() - PAST_SLACK_MS) return { ok: false, error: `"${stage.title}" starts in the past.` };
    if (w.openAt < previousClose) return { ok: false, error: `"${stage.title}" must start after the previous stage's window ends.` };
    previousClose = w.closeAt;
  }
  return { ok: true, byStage };
}

const fail = (error: string): InviteApplicantResult => ({ ok: false, error });

const meetingLabel = (provider: string): string => MEETING_LABELS[provider as keyof typeof MEETING_LABELS] ?? provider;

const PLAN_SHAPE = z
  .array(
    z.object({
      id: z.string().min(1).max(60),
      title: z.string().min(1).max(80),
      roundIds: z.array(z.string().max(60)).max(50),
      kind: z.enum(["ai", "meeting"]),
      lengthMin: z.number().int().min(1).max(240),
      provider: z.string().max(40).optional(),
    }).passthrough(),
  )
  .min(1)
  .max(10);

async function applicationIdByKey(db: Db, jobId: string, key: string): Promise<string | undefined> {
  const [row] = await db.select({ id: applications.id }).from(applications).where(and(eq(applications.jobId, jobId), eq(applications.idempotencyKey, key)));
  return row?.id;
}

/** Creates the application and its first sessions in one batch, then sends the calendar invitations its meeting stages asked for. */
export async function inviteApplicantCore(db: Db, jobId: string, input: InviteApplicantInput, ctx: InviteApplicantContext): Promise<InviteApplicantResult> {
  const now = ctx.now ?? new Date();
  const name = String(input?.name ?? "").trim();
  const email = String(input?.email ?? "").trim();
  if (name.length < 2 || name.length > 120) return fail("Enter the candidate's name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return fail("Enter a valid email.");
  const timeFactor = input.timeFactor ?? 100;
  if (!(TIME_FACTORS as readonly number[]).includes(timeFactor)) return fail("Pick a time allowance from the list.");
  const key = input.idempotencyKey === undefined ? null : String(input.idempotencyKey).slice(0, 100);
  if (key !== null && key.length === 0) return fail("Invalid request key.");

  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || job.status !== "published") return fail("Publish the interview guide before inviting candidates.");
  if (job.archivedAt) return fail("This job is archived. Restore it to invite candidates.");

  if (key !== null) {
    const again = await applicationIdByKey(db, jobId, key);
    if (again) return { ok: true, applicationId: again };
  }

  const mode: StageMode = input.mode ?? job.stageMode ?? "combined";
  const plan: StageDef[] | null = job.stages && job.stages.length > 0 ? job.stages : (input.stages ?? null);
  if (!job.stages?.length && input.stages) {
    const shape = PLAN_SHAPE.safeParse(input.stages);
    if (!shape.success) return fail("The stage plan is not valid: use 1 to 10 stages, each with a title up to 80 characters and a length of 1 to 240 minutes.");
  }
  if (plan && plan.length > 0) {
    const check = validateStagePlan(job.guide as Guide, mode, plan);
    if (!check.ok) return fail(check.issues[0] ?? "The stage plan is not valid.");
  } else if (mode !== "combined") return fail("This job has no stage plan yet. Add stages first, or use one combined interview.");
  const stages = plan && plan.length > 0 ? plan : null;
  const multi = !!stages && stages.length > 1;

  let windows: Map<string, StageWindow> | null = null;
  if (mode === "scheduled") {
    const w = checkWindows(stages!, input.windows, input.timeZone, now);
    if (!w.ok) return fail(w.error);
    windows = w.byStage;
  } else if (input.timeZone !== undefined && !isKnownTimeZone(input.timeZone)) return fail(UNKNOWN_TIME_ZONE);
  if (input.candidateTimeZone !== undefined && !isKnownTimeZone(input.candidateTimeZone)) return fail("The candidate's time zone is not recognised.");

  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const retentionDays = cfg?.retentionDays ?? 30;
  const capDays = stagesMaxRetentionDays(retentionDays);
  if (windows) for (const w of windows.values()) if (w.closeAt > now.getTime() + capDays * DAY_MS) return fail(`A stage window cannot end more than ${capDays} days from now: that is the longest an application is kept (the retention limit). Choose an earlier end.`);
  const meetingIn = new Map((input.meeting ?? []).map((m) => [m.stageId, m]));
  for (const m of meetingIn.values()) if ((m.ref ?? "").length > 500) return fail("The meeting link is too long (500 characters at most).");
  for (const m of meetingIn.values()) if (!stages?.some((s) => s.id === m.stageId && s.kind === "meeting")) return fail("A meeting setting names a stage that is not a meeting stage.");
  for (const s of stages ?? []) {
    if (s.kind !== "meeting") continue;
    if (!s.provider || !(cfg?.transcriptProviders ?? []).includes(s.provider as never)) return fail(`Transcript import for ${s.provider ? meetingLabel(s.provider) : "the meeting platform"} is switched off in Settings.`);
  }

  const toCreate = stages ? (mode === "scheduled" ? stages.map((s, i) => ({ s, i })) : [{ s: stages[0]!, i: 0 }]) : [{ s: null as StageDef | null, i: 0 }];
  const newIds = ctx.ids ?? newId;
  const applicationId = newIds();
  const ttl = inviteTtlDays();

  const emailKey = email.toLowerCase();
  const dupRows = await db
    .select({ id: candidates.id, applicationId: candidates.applicationId })
    .from(candidates)
    .where(and(eq(candidates.jobId, jobId), isNull(candidates.deletedAt), isNull(candidates.cancelledAt), sql`lower(trim(${candidates.email})) = ${emailKey}`, sql`(${candidates.applicationId} IS NULL OR ${candidates.applicationId} <> ${applicationId})`));
  const duplicateOf = [...new Map(dupRows.map((d) => [d.applicationId ?? d.id, d.id])).values()];

  const built: Built[] = [];
  let lastMark = now.getTime();
  for (const { s, i } of toCreate) {
    const w = s && windows ? windows.get(s.id)! : null;
    const closeAt = w ? new Date(w.closeAt) : null;
    const token = generateToken();
    const meetingCfg = s ? meetingIn.get(s.id) : undefined;
    const issued = i === 0;
    const tokenExpiresAt = stageTokenExpiry(now, ttl, closeAt);
    lastMark = Math.max(lastMark, tokenExpiresAt.getTime(), closeAt?.getTime() ?? 0);
    built.push({
      token,
      stage: s,
      issued,
      row: {
        id: newIds(),
        jobId,
        name,
        email,
        tokenHash: hashToken(token),
        tokenExpiresAt,
        timeFactor: s?.kind === "meeting" ? 100 : timeFactor,
        kind: s?.kind ?? "ai",
        meetingProvider: s?.kind === "meeting" ? (s.provider as never) : null,
        meetingRef: s?.kind === "meeting" ? (meetingCfg?.ref?.trim() || null) : null,
        meetingAt: s?.kind === "meeting" && w ? new Date(w.openAt) : null,
        createdAt: now,
        applicationId,
        stageIndex: i,
        stageId: s?.id ?? null,
        openAt: w ? new Date(w.openAt) : null,
        closeAt,
        linkIssuedAt: issued ? now : null,
      },
    });
  }
  const purgeAfter = new Date(multi ? Math.min(lastMark + retentionDays * DAY_MS, now.getTime() + capDays * DAY_MS) : built[0]!.row.tokenExpiresAt.getTime() + retentionDays * DAY_MS);
  for (const b of built) b.row.purgeAfter = purgeAfter;

  try {
    await db.batch([
      db.insert(applications).values({ id: applicationId, jobId, mode, stages, status: "active", purgeAfter, createdAt: now, idempotencyKey: key }),
      ...built.map((b) => db.insert(candidates).values(b.row)),
    ]);
  } catch {
    if (key !== null) {
      const winner = await applicationIdByKey(db, jobId, key);
      if (winner) return { ok: true, applicationId: winner };
    }
    return fail("The invitation could not be saved. Nothing was created. Try again.");
  }

  const first = built[0]!;
  await audit(db, { actor: ctx.actor, action: "invite_created", candidateId: first.row.id!, jobId, detail: multi ? `${built.length} stage(s), ${mode}` : null });

  const calendar = await sendStageInvitations(db, ctx, { built, meetingIn, windows, cfg, jobTitle: job.title, candidate: { name, email, jobId }, timeZone: input.candidateTimeZone ?? input.timeZone ?? "UTC" });

  return { ok: true, applicationId, firstLink: `${ctx.base}/i/${first.token}`, ...(duplicateOf.length > 0 ? { duplicateOf } : {}), ...(calendar ? { calendar } : {}) };
}

/** Sends the calendar invitation of each first-stage meeting that asked for one and returns the note shown to the recruiter. */
async function sendStageInvitations(
  db: Db,
  ctx: InviteApplicantContext,
  o: {
    built: Built[];
    meetingIn: Map<string, MeetingSetting>;
    windows: Map<string, StageWindow> | null;
    cfg: typeof settings.$inferSelect | undefined;
    jobTitle: string;
    candidate: { name: string; email: string; jobId: string };
    timeZone: string;
  },
): Promise<CalendarNote | undefined> {
  let calendar: CalendarNote | undefined;
  const provider = activeCalendar(o.cfg?.calendarProvider);
  for (const b of o.built) {
    const meetingCfg = b.stage ? o.meetingIn.get(b.stage.id) : undefined;
    if (!meetingCfg?.sendInvitation || !b.stage || b.stage.kind !== "meeting") continue;
    if ((b.row.stageIndex ?? 0) > 0) {
      calendar ??= { ok: true, message: "Calendar invitations for later stages are sent when each stage is advanced (Send link by calendar)." };
      continue;
    }
    const w = o.windows?.get(b.stage.id);
    if (!provider || !w) {
      calendar = { ok: false, message: !provider ? "No calendar is connected (see Settings). Send the link yourself." : "Set a time for the meeting to send a calendar invitation." };
      continue;
    }
    const minutes = b.stage.lengthMin;
    const text = invitationText({ agencyName: o.cfg?.agencyName ?? "Interviewer", jobTitle: o.jobTitle, link: `${ctx.base}/i/${b.token}`, minutes, invite: meetingInvite(meetingLabel(String(b.stage.provider)), b.row.meetingRef) });
    const sent = await sendInvitation(db, { provider, candidate: { id: b.row.id!, ...o.candidate }, text, when: { start: new Date(w.openAt), end: new Date(w.openAt + (minutes + 5) * 60_000), timeZone: o.timeZone }, actor: ctx.actor, organizer: ctx.organizer });
    calendar = sent.ok ? { ok: true, message: "Calendar invitation sent." } : { ok: false, message: sent.error };
  }
  return calendar;
}
