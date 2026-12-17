import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { linkUsableSql, refusalFor, sessionReadableSql, sessionUsableSql } from "./stages/links";
import type { Db } from "./db";
import { candidates, type Candidate } from "./db/schema";
import { newId } from "./ids";
import type { InterviewState } from "./interview/state";
import type { ParsedTiming } from "./timing";

// Candidate links carry a 256-bit random token. Only its SHA-256 hash is stored.
// A link is single-use: the first successful start consumes it and binds the
// interview to a session key held in an httpOnly cookie on that browser.

export const CANDIDATE_COOKIE = "iv_session";

export const generateToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Extra-time allowances a recruiter can give, in percent of standard time. */
export const TIME_FACTORS = [100, 125, 150, 200] as const;

export type InviteStatus = "invited" | "started" | "completed" | "expired";

/** Status shown to the recruiter. "expired" applies only to links that were never used. */
export function inviteStatus(c: Pick<Candidate, "status" | "tokenExpiresAt">, now = new Date()): InviteStatus {
  if (c.status === "completed") return "completed";
  if (c.status === "started") return "started";
  return c.tokenExpiresAt.getTime() <= now.getTime() ? "expired" : "invited";
}

export async function createInvite(
  db: Db,
  input: { jobId: string; name: string; email: string; ttlDays: number; now?: Date; /** Days kept after the link expires; sets the deletion date in the same write. */ retentionDays?: number; /** 100 = standard time; 150 = 50% extra. */ timeFactor?: number; /** When an AI interview is planned to take place; the link offers it as a calendar event. */ scheduledAt?: Date | null; /** How the time is set (lib/timing.ts); overrides `scheduledAt`. */ timing?: ParsedTiming; /** When the link stops working, instead of `ttlDays` from now. */ expiresAt?: Date; /** A person interviews on a meeting platform; the link only records transcript consent. */ meeting?: { provider: "lark" | "microsoft" | "google" | "zoom"; ref: string | null; at: Date | null } },
): Promise<{ candidate: Candidate; token: string; /** Live invites on the same job with the same email (any case). A warning only: the invite is still created. */ duplicateOf: string[] }> {
  const now = input.now ?? new Date();
  const expires = input.expiresAt ?? new Date(now.getTime() + input.ttlDays * 24 * 60 * 60 * 1000);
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
      // An invite that is never used is still personal data: it gets a deletion date from the start.
      purgeAfter: input.retentionDays === undefined ? null : new Date(expires.getTime() + input.retentionDays * 24 * 60 * 60 * 1000),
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

/**
 * The rows that are one person: every session of their application, or the one session when it has none. Their invite is
 * unused only while none of them has started: once a candidate has spoken, their name and email are what they agreed under.
 */
const unusedPersonSql = (row: Pick<Candidate, "id" | "applicationId">) =>
  and(
    row.applicationId ? eq(candidates.applicationId, row.applicationId) : eq(candidates.id, row.id),
    isNull(candidates.deletedAt),
    sql`NOT EXISTS (SELECT 1 FROM candidates o WHERE (o.id = ${row.id} OR o.application_id = ${row.applicationId ?? ""}) AND (o.started_at IS NOT NULL OR o.token_consumed_at IS NOT NULL OR o.status <> 'invited'))`,
  );
/** A random hash nobody holds the token for: the link that was sent stops working. */
const voidedTokenSql = sql`lower(hex(randomblob(32)))`;

/**
 * Renames an unused invite, on every session of the person, in one conditional write: a candidate who starts in between
 * keeps the details they started with. `voidLink` kills the link that was sent (a new email needs a new link). Returns the
 * rows changed; none when the person has started.
 */
export function editUnusedInvite(db: Db, row: Pick<Candidate, "id" | "applicationId">, change: { name: string; email: string; voidLink: boolean }) {
  return db
    .update(candidates)
    .set({ name: change.name, email: change.email, tokenHash: change.voidLink ? voidedTokenSql : sql`${candidates.tokenHash}` })
    .where(unusedPersonSql(row))
    .returning({ id: candidates.id, stageIndex: candidates.stageIndex, cancelledAt: candidates.cancelledAt });
}

/** Kills every link of a person who has not started, in one conditional write, so nobody can start while their invite is withdrawn. */
export function voidUnusedInvite(db: Db, row: Pick<Candidate, "id" | "applicationId">) {
  return db.update(candidates).set({ tokenHash: voidedTokenSql }).where(unusedPersonSql(row)).returning({ id: candidates.id });
}

export async function findByToken(db: Db, token: string): Promise<Candidate | undefined> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return undefined;
  const [row] = await db.select().from(candidates).where(eq(candidates.tokenHash, hashToken(token))).limit(1);
  return row;
}

export type ConsumeResult =
  | { ok: true; candidate: Candidate; sessionKey: string }
  | { ok: false; reason: "not_found" | "expired" | "used" | "deleted" | "cancelled" | "closed" | "busy" }
  /** The stage window has not opened, or the previous stage has not been proceeded yet. `openAt` is UTC ms when known. */
  | { ok: false; reason: "not_open_yet"; openAt?: number };

/**
 * Starts the interview for a link, exactly once. The UPDATE only matches an
 * unconsumed, unexpired row, so two concurrent starts cannot both succeed.
 * Interviews are spoken: every start, a resumed one included, is in voice mode.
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
  // A meeting interview's link only records consent; it never starts an AI interview.
  if (existing.kind === "meeting") return { ok: false, reason: "not_found" };

  // A recruiter can reopen an interrupted interview with a fresh link. It then
  // continues from the saved transcript, and the time away does not count.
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
      // Frozen here: a later change in whether the server can record never changes what this candidate agreed to.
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
    // One predicate for every entry point (design-v2 D3): unconsumed, unexpired, not cancelled, application active, inside its
    // window, predecessor stage proceeded, no other session of the application started. All inside this one statement.
    .where(and(eq(candidates.id, existing.id), linkUsableSql(now)))
    .returning();

  if (candidate) return { ok: true, candidate, sessionKey };
  const [fresh] = await db.select().from(candidates).where(eq(candidates.id, existing.id));
  const why = fresh ? await refusalFor(db, fresh, now) : null;
  if (!why) return { ok: false, reason: "used" }; // lost a race with another start
  return why.reason === "not_open_yet" ? { ok: false, reason: "not_open_yet", openAt: why.openAt } : { ok: false, reason: why.reason };
}

export const sessionCookieValue = (candidateId: string, sessionKey: string) => `${candidateId}.${sessionKey}`;

/** Returns the candidate when the cookie value matches the stored session hash. */
export async function candidateFromSession(db: Db, cookieValue: string | undefined, opts: { forWithdraw?: boolean; strict?: boolean } = {}): Promise<Candidate | undefined> {
  if (!cookieValue) return undefined;
  const dot = cookieValue.indexOf(".");
  if (dot < 1) return undefined;
  const id = cookieValue.slice(0, dot);
  const key = cookieValue.slice(dot + 1);
  // Not cancelled, application not rejected or erased (design-v2 D3). A candidate who wants their data erased is the one
  // exception: withdrawing must keep working after a rejection or a cancel.
  const [row] = await db
    .select()
    .from(candidates)
    // By default (the candidate's own pages, read-only lookups) a finished session is accepted whatever became of its application,
    // so the closing page looks the same after a hold, a reject or a shortlist. Routes that write to a live interview pass `strict`.
    .where(and(eq(candidates.id, id), opts.forWithdraw ? isNull(candidates.deletedAt) : opts.strict ? sessionUsableSql : sessionReadableSql))
    .limit(1);
  if (!row?.sessionHash || row.deletedAt) return undefined;
  const expected = Buffer.from(row.sessionHash, "hex");
  const given = Buffer.from(hashToken(key), "hex");
  return expected.length === given.length && timingSafeEqual(expected, given) ? row : undefined;
}
