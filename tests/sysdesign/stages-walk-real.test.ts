import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, settings, type Candidate } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { consumeInvite, generateToken, hashToken } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { decide, type DecideEvent } from "@/lib/stages/decide";
import { issueStageLink } from "@/lib/stages/links";
import { cancelStageRow, rescheduleStageRow } from "@/lib/stages/schedule";
import type { StageDef, StageMode } from "@/lib/stages/types";

// b1 step 3 (second half): the random walk against the REAL actions on a temp libSQL file. Invariants are asserted by SQL
// after every step. Two recruiters (or a recruiter and a candidate) sometimes act at the same moment.

const H = 3_600_000;
const WALKS = 300;
const STEPS = 22;
const PLAN: StageDef[] = [
  { id: "s1", title: "One", roundIds: ["a"], kind: "ai", lengthMin: 20 },
  { id: "s2", title: "Two", roundIds: ["b"], kind: "ai", lengthMin: 20 },
  { id: "s3", title: "Three", roundIds: ["c"], kind: "ai", lengthMin: 20 },
];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let db: Db;
beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-walk-"));
  db = await openDb(`file:${path.join(dir, "test.db")}`);
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
});

async function create(walk: number, mode: StageMode) {
  const now = Date.now();
  const appId = `w${walk}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode, stages: PLAN, status: "active", createdAt: new Date(now - H) });
  const stages = mode === "scheduled" ? 3 : 1;
  for (let i = 0; i < stages; i++) {
    await db.insert(candidates).values({
      id: `${appId}_${i}`, jobId: "job1", name: "Sam", email: `w${walk}@example.com`, applicationId: appId, stageIndex: i, stageId: PLAN[i]!.id,
      tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(now + 72 * H), createdAt: new Date(now - H), kind: "ai",
      openAt: mode === "scheduled" ? new Date(i === 0 ? now - 1000 : now + (i + 1) * 24 * H) : null, closeAt: mode === "scheduled" ? new Date(i === 0 ? now + 2 * H : now + (i + 1) * 24 * H + 2 * H) : null,
    });
  }
  return appId;
}

const all = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));

/** SQL-level invariants (design-v1 section 3, the ones observable from rows). Returns violations. */
async function check(appId: string): Promise<string[]> {
  const v: string[] = [];
  const [app] = await db.select().from(applications).where(eq(applications.id, appId));
  const rows = await all(appId);
  const live = rows.filter((r) => !r.cancelledAt);
  const byIndex = new Map<number, Candidate[]>();
  for (const r of live) byIndex.set(r.stageIndex, [...(byIndex.get(r.stageIndex) ?? []), r]);
  for (const [i, l] of byIndex) if (l.length > 1) v.push(`1: ${l.length} live rows at stage ${i}`);
  if (live.filter((r) => r.status === "started").length > 1) v.push("2: two sessions started at once");
  for (const r of live) {
    if (r.stageIndex > 0 && (r.status === "started" || r.status === "completed")) {
      const pred = (byIndex.get(r.stageIndex - 1) ?? [])[0];
      if (!pred || pred.decision !== "proceed") v.push(`3: stage ${r.stageIndex} ran without a proceeded stage ${r.stageIndex - 1}`);
    }
    if (r.stageIndex > 0 && !r.unlockedAt && app!.mode === "gated") v.push(`4: gated stage ${r.stageIndex} has no unlock record`);
  }
  if (app!.status === "rejected") {
    // The session that carries the reject stays as it was (state "rejected"; the link predicate refuses it). Every other one is cancelled or finished.
    if (live.some((r) => (r.status === "invited" || r.status === "started") && r.decision !== "reject")) v.push("5: rejected application still has an unfinished live session");
    if (!live.some((r) => r.decision === "reject")) v.push("5b: rejected application without a rejected session");
  }
  if (app!.status === "shortlisted" && !live.some((r) => r.decision === "shortlist")) v.push("6: shortlisted application without a shortlisted session");
  if (app!.status === "active" && live.some((r) => r.decision === "reject" || r.decision === "shortlist") && rows.length > 1) v.push("6b: active application holds a final decision");
  for (const r of rows) if (r.cancelledAt && (r.sessionHash || r.status === "started")) v.push(`7: cancelled stage ${r.stageIndex} keeps a session`);
  // one decision per row, with its author and time
  for (const r of rows) if (!!r.decision !== !!r.decisionAt || !!r.decision !== !!r.decisionBy) v.push(`8: row ${r.stageIndex} decision/at/by disagree`);
  // a stage that was unlocked (gated) has a recruiter on record
  for (const r of rows) if (!!r.unlockedAt !== !!r.unlockedBy) v.push(`9: row ${r.stageIndex} unlock time/author disagree`);
  // retention: one date across the live rows of a multi-stage application, equal to the application's
  const dates = new Set(live.map((r) => r.purgeAfter?.getTime() ?? null));
  if (dates.size > 1 && live.some((r) => r.purgeAfter)) v.push(`10: live rows carry different purge dates`);
  return v;
}

async function candidateStart(row: Candidate): Promise<void> {
  const fresh = await issueStageLink(db, row.id, { ttlDays: 7, regenerate: true });
  if (!fresh.ok) return;
  await consumeInvite(db, fresh.token, { mode: "voice", state: initialState() });
}
async function candidateFinish(row: Candidate, interrupted: boolean): Promise<void> {
  await db.update(candidates).set({ status: "completed", completedAt: new Date(), endedReason: interrupted ? "connection_lost" : "completed" }).where(and(eq(candidates.id, row.id), eq(candidates.status, "started"), isNull(candidates.cancelledAt)));
}

describe(`${WALKS} seeded walks against the real actions on a temp libSQL file`, () => {
  it("keeps every SQL invariant after every step, with two-actor interleavings", async () => {
    let applied = 0;
    let refused = 0;
    let interleaved = 0;
    const failures: string[] = [];
    for (let walk = 0; walk < WALKS; walk++) {
      const rand = rng(1000 + walk);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
      const mode: StageMode = rand() < 0.5 ? "gated" : "scheduled";
      const appId = await create(walk, mode);
      const events: DecideEvent[] = ["recruiter_advance", "recruiter_hold", "recruiter_reject", "recruiter_shortlist", "recruiter_clear_decision"];

      const act = async (): Promise<void> => {
        const rows = (await all(appId)).filter((r) => !r.cancelledAt);
        if (rows.length === 0) return;
        const row = pick(rows);
        const roll = rand();
        if (roll < 0.22) return candidateStart(row);
        if (roll < 0.40) return candidateFinish(row, rand() < 0.2);
        if (roll < 0.84) {
          const r = await decide(db, row.id, pick(events), "r@example.com", { confirmed: rand() < 0.6, acknowledged: rand() < 0.5 });
          r.ok ? applied++ : refused++;
          return;
        }
        if (roll < 0.92) {
          const now = Date.now();
          const r = await rescheduleStageRow(db, row.id, now - 1000, now + 2 * H, "r@example.com");
          r.ok ? applied++ : refused++;
          return;
        }
        const r = await cancelStageRow(db, row.id, "r@example.com");
        r.ok ? applied++ : refused++;
      };

      for (let step = 0; step < STEPS; step++) {
        if (rand() < 0.2) {
          interleaved++;
          await Promise.all([act(), act()]);
        } else await act();
        const violations = await check(appId);
        if (violations.length > 0) {
          failures.push(`walk ${walk} (${mode}) step ${step}: ${violations.join("; ")}`);
          break;
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    // The walk really did something: many accepted and many refused actions, and real overlaps.
    // (Most walks end early with a reject, so the totals are in the hundreds, not the thousands.)
    expect(applied).toBeGreaterThan(400);
    expect(refused).toBeGreaterThan(400);
    expect(interleaved).toBeGreaterThan(300);
  }, 240_000);
});
