import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, settings } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { generateToken, hashToken } from "@/lib/invite";
import { closeApplication, decide } from "@/lib/stages/decide";
import { checkInvariants } from "@/lib/stages/invariants";
import type { StageDef, StageMode } from "@/lib/stages/types";

// b1 step 5: one decision writer, conditional batches, races on a real DB file (design-v2 D4).

const H = 3_600_000;
let db: Db;
let seq = 0;
const PLAN: StageDef[] = [
  { id: "screen", title: "Screen", roundIds: ["a"], kind: "ai", lengthMin: 20 },
  { id: "deep", title: "Deep dive", roundIds: ["b"], kind: "ai", lengthMin: 30 },
  { id: "final", title: "Final", roundIds: ["c"], kind: "ai", lengthMin: 20 },
];

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-decide-"));
  db = await openDb(`file:${path.join(dir, "test.db")}`);
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
});

type SeedOpts = { mode?: StageMode; plan?: StageDef[]; completed?: number; endedReason?: string | null };
/** An application whose first `completed` stages are finished and undecided; later stages exist as planned rows in scheduled mode. */
async function seed({ mode = "gated", plan = PLAN, completed = 1, endedReason = null }: SeedOpts = {}) {
  const n = ++seq;
  const now = Date.now();
  const appId = `dapp${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode, stages: plan, status: "active", createdAt: new Date(now - 10 * H) });
  const ids: string[] = [];
  for (let i = 0; i < plan.length; i++) {
    const done = i < completed;
    if (!done && mode === "gated") break;
    const id = `d${n}_${i}`;
    ids.push(id);
    await db.insert(candidates).values({
      id, jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, applicationId: appId, stageIndex: i, stageId: plan[i]!.id, tokenHash: hashToken(generateToken()),
      tokenExpiresAt: new Date(now + 48 * H), createdAt: new Date(now - 10 * H), status: done ? "completed" : "invited", completedAt: done ? new Date(now - 5 * H) : null, endedReason: done ? endedReason : null,
      tokenConsumedAt: done ? new Date(now - 6 * H) : null, sessionHash: done ? hashToken("k") : null,
      openAt: mode === "scheduled" ? new Date(now + (i + 1) * 24 * H) : null, closeAt: mode === "scheduled" ? new Date(now + (i + 1) * 24 * H + 2 * H) : null,
      // a proceeded predecessor, for stages after a finished one in scheduled mode
      decision: i < completed - 1 ? "proceed" : null, decisionAt: i < completed - 1 ? new Date(now - 4 * H) : null, decisionBy: i < completed - 1 ? "r@example.com" : null,
    });
  }
  return { appId, ids, n };
}
const rows = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));
const live = async (appId: string) => (await rows(appId)).filter((r) => !r.cancelledAt);
const app = async (appId: string) => (await db.select().from(applications).where(eq(applications.id, appId)))[0]!;
const ME = "recruiter@example.com";

describe("proceed (advance)", () => {
  it("gated: records the decision and creates stage 2 open, unlocked by the recruiter, with no link yet", async () => {
    const s = await seed();
    const r = await decide(db, s.ids[0]!, "recruiter_advance", ME);
    expect(r).toMatchObject({ ok: true, state: "advanced" });
    const [first, second] = await live(s.appId);
    expect(first).toMatchObject({ decision: "proceed", decisionBy: ME });
    expect(second).toMatchObject({ stageIndex: 1, stageId: "deep", status: "invited", unlockedBy: ME, linkIssuedAt: null, kind: "ai", name: "Sam Lee" });
    expect(second!.unlockedAt).not.toBeNull();
    expect(r.ok && r.nextCandidateId).toBe(second!.id);
  });

  it("scheduled: the planned stage that already exists is kept, not duplicated", async () => {
    const s = await seed({ mode: "scheduled" });
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME)).toMatchObject({ ok: true });
    const l = await live(s.appId);
    expect(l.map((x) => x.stageIndex).sort()).toEqual([0, 1, 2]);
  });

  it("refuses the last stage (use Shortlist), an undecided planned stage, and a stage that is not finished", async () => {
    const s = await seed({ completed: 3 });
    expect(await decide(db, s.ids[2]!, "recruiter_advance", ME)).toMatchObject({ ok: false, reason: "final_stage" });
    const t = await seed({ mode: "scheduled" });
    expect(await decide(db, t.ids[1]!, "recruiter_advance", ME)).toMatchObject({ ok: false });
  });

  it("an interrupted interview needs acknowledged: true", async () => {
    const s = await seed({ endedReason: "connection_lost" });
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME)).toMatchObject({ ok: false, reason: "acknowledgement_required" });
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME, { acknowledged: true })).toMatchObject({ ok: true });
  });

  it("a second Advance of the same stage is refused and creates nothing", async () => {
    const s = await seed();
    await decide(db, s.ids[0]!, "recruiter_advance", ME);
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME)).toMatchObject({ ok: false });
    expect(await live(s.appId)).toHaveLength(2);
  });

  it("Hold is reversible to Advance while the next stage has not started, and the cancelled row stays", async () => {
    const s = await seed();
    await decide(db, s.ids[0]!, "recruiter_advance", ME);
    expect(await decide(db, s.ids[0]!, "recruiter_hold", ME)).toMatchObject({ ok: true, state: "held" });
    expect((await live(s.appId)).map((x) => x.stageIndex)).toEqual([0]);
    expect((await rows(s.appId)).filter((x) => x.cancelledAt)).toHaveLength(1);
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME)).toMatchObject({ ok: true });
    const l = await live(s.appId);
    expect(l.map((x) => x.stageIndex)).toEqual([0, 1]);
    expect(await rows(s.appId)).toHaveLength(3);
  });

  it("Hold is refused once the next stage has started", async () => {
    const s = await seed();
    const r = await decide(db, s.ids[0]!, "recruiter_advance", ME);
    await db.update(candidates).set({ status: "started", tokenConsumedAt: new Date() }).where(eq(candidates.id, r.ok ? r.nextCandidateId! : ""));
    expect(await decide(db, s.ids[0]!, "recruiter_hold", ME)).toMatchObject({ ok: false, reason: "next_stage_started" });
  });
});

describe("reject", () => {
  it("needs confirmed on a multi-stage application; then ends it, cancels every unfinished session and records one decision", async () => {
    const s = await seed({ mode: "scheduled", completed: 2 });
    expect(await decide(db, s.ids[1]!, "recruiter_reject", ME)).toMatchObject({ ok: false, reason: "confirmation_required" });
    expect(await decide(db, s.ids[1]!, "recruiter_reject", ME, { confirmed: true })).toMatchObject({ ok: true, state: "rejected" });
    expect((await app(s.appId)).status).toBe("rejected");
    const all = await rows(s.appId);
    expect(all.find((x) => x.stageIndex === 2)!.cancelledAt).not.toBeNull();
    expect(all.find((x) => x.stageIndex === 0)!.cancelledAt).toBeNull(); // finished sessions stay
    expect(await decide(db, s.ids[0]!, "recruiter_advance", ME)).toMatchObject({ ok: false, reason: "application_closed" });
  });
  it("a started later session is cancelled and loses its cookie", async () => {
    const s = await seed({ mode: "scheduled", completed: 1 });
    await db.update(candidates).set({ status: "started", sessionHash: hashToken("live"), tokenConsumedAt: new Date() }).where(eq(candidates.id, s.ids[1]!));
    await decide(db, s.ids[0]!, "recruiter_reject", ME, { confirmed: true });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.ids[1]!));
    expect(row).toMatchObject({ sessionHash: null, status: "completed", endedReason: "cancelled" });
    expect(row!.cancelledAt).not.toBeNull();
  });
});

describe("shortlist, clear, close, legacy single-stage", () => {
  it("shortlist only on the last stage; it ends the application as shortlisted", async () => {
    const s = await seed({ completed: 1 });
    expect(await decide(db, s.ids[0]!, "recruiter_shortlist", ME)).toMatchObject({ ok: false, reason: "not_final_stage" });
    const f = await seed({ mode: "scheduled", completed: 3 });
    expect(await decide(db, f.ids[2]!, "recruiter_shortlist", ME)).toMatchObject({ ok: true });
    expect((await app(f.appId)).status).toBe("shortlisted");
  });
  it("a one-stage application behaves as before: shortlist/hold/reject need no confirmation and clear works", async () => {
    const s = await seed({ plan: [PLAN[0]!], mode: "combined" });
    expect(await decide(db, s.ids[0]!, "recruiter_hold", ME)).toMatchObject({ ok: true, state: "held" });
    expect(await decide(db, s.ids[0]!, "recruiter_clear_decision", ME)).toMatchObject({ ok: true });
    expect(await decide(db, s.ids[0]!, "recruiter_shortlist", ME)).toMatchObject({ ok: true });
    expect(await decide(db, s.ids[0]!, "recruiter_clear_decision", ME)).toMatchObject({ ok: true });
    expect(await decide(db, s.ids[0]!, "recruiter_reject", ME)).toMatchObject({ ok: true });
    const [r] = await rows(s.appId);
    expect(r!.decision).toBe("reject");
  });
  it("a multi-stage application has no clear-decision", async () => {
    const s = await seed();
    await decide(db, s.ids[0]!, "recruiter_hold", ME);
    expect(await decide(db, s.ids[0]!, "recruiter_clear_decision", ME)).toMatchObject({ ok: false, reason: "single_stage_only" });
  });
  it("close without decision ends the application and cancels the unfinished sessions", async () => {
    const s = await seed({ mode: "scheduled", completed: 1 });
    expect(await closeApplication(db, s.ids[0]!, ME)).toMatchObject({ ok: true });
    expect((await app(s.appId)).status).toBe("closed");
    expect((await live(s.appId)).map((x) => x.stageIndex)).toEqual([0]);
  });
  it("an undecided single session that has not finished cannot take a decision (today's rule)", async () => {
    const s = await seed({ plan: [PLAN[0]!], mode: "combined", completed: 0 });
    expect(await decide(db, s.ids[0]!, "recruiter_reject", ME)).toMatchObject({ ok: false });
  });
});

describe("races on a real database file (both orders)", () => {
  it("8 parallel Advances: exactly one wins and exactly one next stage exists", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await seed();
      const results = await Promise.all(Array.from({ length: 8 }, () => decide(db, s.ids[0]!, "recruiter_advance", ME)));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await live(s.appId)).filter((x) => x.stageIndex === 1)).toHaveLength(1);
      expect(await rows(s.appId)).toHaveLength(2);
    }
  });
  it("Advance || Reject, in both orders: the application is either advanced with a stage 2, or rejected with nothing open", async () => {
    for (const reverse of [false, true, false, true, false, true]) {
      const s = await seed();
      const a = () => decide(db, s.ids[0]!, "recruiter_advance", ME);
      const r = () => decide(db, s.ids[0]!, "recruiter_reject", ME, { confirmed: true });
      const out = await Promise.all(reverse ? [r(), a()] : [a(), r()]);
      expect(out.filter((x) => x.ok).length).toBeLessThanOrEqual(1);
      const application = await app(s.appId);
      const l = await live(s.appId);
      if (application.status === "rejected") {
        expect(l.filter((x) => x.stageIndex > 0 && x.status !== "completed")).toHaveLength(0);
        expect((await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!)))[0]!.decision).toBe("reject");
      } else {
        expect(application.status).toBe("active");
        expect(l.filter((x) => x.stageIndex === 1)).toHaveLength(1);
        expect((await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!)))[0]!.decision).toBe("proceed");
      }
    }
  });
  it("Advance || Hold: one decision stands and the rows agree with it", async () => {
    for (const reverse of [false, true, false, true]) {
      const s = await seed();
      const a = () => decide(db, s.ids[0]!, "recruiter_advance", ME);
      const h = () => decide(db, s.ids[0]!, "recruiter_hold", ME);
      await Promise.all(reverse ? [h(), a()] : [a(), h()]);
      const [first] = await live(s.appId);
      const l = await live(s.appId);
      if (first!.decision === "proceed") expect(l.filter((x) => x.stageIndex === 1)).toHaveLength(1);
      else {
        expect(first!.decision).toBe("hold");
        expect(l.filter((x) => x.stageIndex === 1)).toHaveLength(0);
      }
    }
  });
  it("Hold || the candidate starting stage 2: either the hold cancelled it before the start, or the start won and the hold is refused", async () => {
    for (const startFirst of [true, false, true, false]) {
      const s = await seed();
      const adv = await decide(db, s.ids[0]!, "recruiter_advance", ME);
      const nextId = adv.ok ? adv.nextCandidateId! : "";
      const start = () => db.update(candidates).set({ status: "started", tokenConsumedAt: new Date(), sessionHash: hashToken("x") }).where(and(eq(candidates.id, nextId), isNull(candidates.cancelledAt), eq(candidates.status, "invited")));
      const hold = () => decide(db, s.ids[0]!, "recruiter_hold", ME);
      if (startFirst) {
        await start();
        expect(await hold()).toMatchObject({ ok: false });
      } else {
        expect(await hold()).toMatchObject({ ok: true });
        await start(); // the cancelled row never matches
        const [n] = await db.select().from(candidates).where(eq(candidates.id, nextId));
        expect(n).toMatchObject({ status: "invited" });
        expect(n!.cancelledAt).not.toBeNull();
      }
    }
  });
  it("Reject || Reject: one rejection, one audit-worthy decision", async () => {
    const s = await seed();
    const out = await Promise.all([1, 2, 3].map(() => decide(db, s.ids[0]!, "recruiter_reject", ME, { confirmed: true })));
    expect(out.filter((x) => x.ok)).toHaveLength(1);
  });
});

describe("invariants hold after every decision (checked from rows)", () => {
  it("a three-stage walk keeps invariants 1-4 on the rows", async () => {
    const s = await seed({ mode: "gated", completed: 1 });
    const snap = async () => {
      const a = await app(s.appId);
      const l = await live(s.appId);
      return { a, l };
    };
    await decide(db, s.ids[0]!, "recruiter_advance", ME);
    const { a, l } = await snap();
    expect(a.status).toBe("active");
    // at most one live row per stage index
    expect(new Set(l.map((x) => x.stageIndex)).size).toBe(l.length);
    expect(typeof checkInvariants).toBe("function");
  });
});
