// Candidate links: a 256-bit random token stored only as its SHA-256 hash. The first successful start consumes the link and
// binds the interview to a session key held in an httpOnly cookie on that browser.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { linkUsableSql, refusalFor, sessionReadableSql, sessionUsableSql } from "./stages/links";
import type { Db } from "./db";
import { candidates, type Candidate } from "./db/schema";
import { newId } from "./ids";
import type { InterviewState } from "./interview/state";
import type { MeetingProvider } from "./meetings/transcript-types";
import type { ParsedTiming } from "./timing";
import { DAY_MS } from "./time-units";

export const CANDIDATE_COOKIE = "iv_session";

export const generateToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** Whether a string can be a token from generateToken, checked before any lookup. */
export const isTokenShaped = (token: string) => /^[A-Za-z0-9_-]{20,100}$/.test(token);
/** A random hash that no token matches. */
export const voidedTokenSql = sql`lower(hex(randomblob(32)))`;

/** Extra-time allowances a recruiter can give, in percent of standard time. */
export const TIME_FACTORS = [100, 125, 150, 200] as const;

export type InviteStatus = "invited" | "started" | "completed" | "expired";

/** Status shown to the recruiter. "expired" applies only to links that were never used. */
export function inviteStatus(c: Pick<Candidate, "status" | "tokenExpiresAt">, now = new Date()): InviteStatus {
  if (c.status === "completed") return "completed";
  if (c.status === "started") return "started";
  return c.tokenExpiresAt.getTime() <= now.getTime() ? "expired" : "invited";
}

type InviteInput = {
  jobId: string;
  name: string;
  email: string;
  ttlDays: number;
  now?: Date;
  /** Days kept after the link expires. */
  retentionDays?: number;
  /** 100 = standard time; 150 = 50% extra. */
  timeFactor?: number;
  /** When an AI interview is planned to take place. */
  scheduledAt?: Date | null;
  /** How the time is set (lib/timing.ts); overrides `scheduledAt`. */
  timing?: ParsedTiming;
  /** When the link stops working, instead of `ttlDays` from now. */
  expiresAt?: Date;
  /** A person interviews on a meeting platform; the link only records transcript consent. */
  meeting?: { provider: MeetingProvider; ref: string | null; at: Date | null };
};

export async function createInvite(
  db: Db,
  input: InviteInput,
): Promise<{ candidate: Candidate; token: string; /** Live invites on the same job with the same email, any case. */ duplicateOf: string[] }> {
  const now = input.now ?? new Date();
  const expires = input.expiresAt ?? new Date(now.getTime() + input.ttlDays * DAY_MS);
  const emailKey = input.email.trim().toLowerCase();
  const duplicates = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(eq(candidates.jobId, input.jobId), isNull(candidates.deletedAt), sql`lower(trim(${candidates.email})) = ${emailKey}`));
  const token = generateToken();
  const [candidate] = await db
    .insert(candidates)
    .values({
      id: newId(),
      jobId: input.jobId,
      name: input.name,
      email: input.email,
      tokenHash: hashToken(token),
      tokenExpiresAt: expires,
      purgeAfter: input.retentionDays === undefined ? null : new Date(expires.getTime() + input.retentionDays * DAY_MS),
      timeFactor: input.timeFactor ?? 100,
      kind: input.meeting ? "meeting" : "ai",
      meetingProvider: input.meeting?.provider ?? null,
      meetingRef: input.meeting?.ref ?? null,
      meetingAt: input.meeting?.at ?? null,
      scheduledAt: input.meeting ? null : (input.timing?.scheduledAt ?? input.scheduledAt ?? null),
      timing: input.meeting ? "anytime" : (input.timing?.timing ?? (input.scheduledAt ? "fixed" : "anytime")),
      pickWindows: input.meeting ? null : (input.timing?.pickWindows ?? null),
      createdAt: now,
    })
    .returning();
  return { candidate: candidate!, token, duplicateOf: duplicates.map((d) => d.id) };
}

/** The rows that are one person (every session of their application, or the one session when it has none), while none of them has started. */
const unusedPersonSql = (row: Pick<Candidate, "id" | "applicationId">) =>
  and(
    row.applicationId ? eq(candidates.applicationId, row.applicationId) : eq(candidates.id, row.id),
    isNull(candidates.deletedAt),
    sql`NOT EXISTS (SELECT 1 FROM candidates o WHERE (o.id = ${row.id} OR o.application_id = ${row.applicationId ?? ""}) AND (o.started_at IS NOT NULL OR o.token_consumed_at IS NOT NULL OR o.status <> 'invited'))`,
  );

/**
 * Renames an unused invite on every session of the person, in one conditional write. `voidLink` kills the link that was
 * sent. Returns the rows changed; none when the person has started.
 */
export function editUnusedInvite(db: Db, row: Pick<Candidate, "id" | "applicationId">, change: { name: string; email: string; voidLink: boolean }) {
  return db
    .update(candidates)
    .set({ name: change.name, email: change.email, tokenHash: change.voidLink ? voidedTokenSql : sql`${candidates.tokenHash}` })
    .where(unusedPersonSql(row))
    .returning({ id: candidates.id, stageIndex: candidates.stageIndex, cancelledAt: candidates.cancelledAt });
}

/** Kills every link of a person who has not started, in one conditional write. */
export function voidUnusedInvite(db: Db, row: Pick<Candidate, "id" | "applicationId">) {
  return db.update(candidates).set({ tokenHash: voidedTokenSql }).where(unusedPersonSql(row)).returning({ id: candidates.id });
}

export async function findByToken(db: Db, token: string): Promise<Candidate | undefined> {
  if (!isTokenShaped(token)) return undefined;
  const [row] = await db.select().from(candidates).where(eq(candidates.tokenHash, hashToken(token))).limit(1);
  return row;
}

type ConsumeResult =
  | { ok: true; candidate: Candidate; sessionKey: string }
  | { ok: false; reason: "not_found" | "expired" | "used" | "deleted" | "cancelled" | "closed" | "busy" }
  /** `openAt` is UTC ms when known. */
  | { ok: false; reason: "not_open_yet"; openAt?: number };

/**
 * Starts the interview for a link, exactly once. A reopened interview continues from its saved transcript, and the time
 * away does not count. Every start is in voice mode.
 */
export async function consumeInvite(
  db: Db,
  token: string,
  input: { state: InterviewState; noticeVersion?: string; now?: Date; recording?: "on" | "off" },
): Promise<ConsumeResult> {
  const now = input.now ?? new Date();
  const existing = await findByToken(db, token);
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.deletedAt) return { ok: false, reason: "deleted" };
  if (existing.kind === "meeting") return { ok: false, reason: "not_found" };

  const resumed = Boolean(existing.startedAt && existing.state && !existing.state.done);
  const awaySince = existing.completedAt ?? existing.lastSeenAt ?? now;
  const sessionKey = generateToken();
  const [candidate] = await db
    .update(candidates)
    .set({
      tokenConsumedAt: now,
      sessionHash: hashToken(sessionKey),
      status: "started",
      consentAt: now,
      noticeVersion: input.noticeVersion ?? null,
      recording: input.recording ?? "off",
      mode: "voice",
      startedAt: resumed ? existing.startedAt : now,
      pausedMs: resumed ? existing.pausedMs + Math.max(0, now.getTime() - awaySince.getTime()) : 0,
      lastSeenAt: now,
      completedAt: null,
      endedReason: null,
      turnStartedAt: null,
      state: resumed ? existing.state : input.state,
    })
    .where(and(eq(candidates.id, existing.id), linkUsableSql(now)))
    .returning();

  if (candidate) return { ok: true, candidate, sessionKey };
  const [fresh] = await db.select().from(candidates).where(eq(candidates.id, existing.id));
  const why = fresh ? await refusalFor(db, fresh, now) : null;
  if (!why) return { ok: false, reason: "used" };
  return why.reason === "not_open_yet" ? { ok: false, reason: "not_open_yet", openAt: why.openAt } : { ok: false, reason: why.reason };
}

export const sessionCookieValue = (candidateId: string, sessionKey: string) => `${candidateId}.${sessionKey}`;

/**
 * Returns the candidate when the cookie value matches the stored session hash. By default a finished session is readable
 * whatever became of its application; `strict` requires a live one, and `forWithdraw` accepts any session not erased.
 */
export async function candidateFromSession(db: Db, cookieValue: string | undefined, opts: { forWithdraw?: boolean; strict?: boolean } = {}): Promise<Candidate | undefined> {
  if (!cookieValue) return undefined;
  const dot = cookieValue.indexOf(".");
  if (dot < 1) return undefined;
  const id = cookieValue.slice(0, dot);
  const key = cookieValue.slice(dot + 1);
  const scope = opts.forWithdraw ? isNull(candidates.deletedAt) : opts.strict ? sessionUsableSql : sessionReadableSql;
  const [row] = await db.select().from(candidates).where(and(eq(candidates.id, id), scope)).limit(1);
  if (!row?.sessionHash || row.deletedAt) return undefined;
  const expected = Buffer.from(row.sessionHash, "hex");
  const given = Buffer.from(hashToken(key), "hex");
  return expected.length === given.length && timingSafeEqual(expected, given) ? row : undefined;
}
