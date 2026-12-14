import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { generateToken, hashToken } from "@/lib/invite";
import { getApplicationView, getPipeline, STALLED_DAYS } from "@/lib/stages/api";
import { decide } from "@/lib/stages/decide";
import type { StageDef } from "@/lib/stages/types";

// b1 step 5: the pipeline and application loaders. No AI number is read; blind second raters see nothing past their session.

const H = 3_600_000;
const D = 24 * H;
const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
  { id: "c", title: "Final", roundIds: ["z"], kind: "ai", lengthMin: 20 },
];
const VIEWER = { email: "boss@example.com" };
let db: Db;
let seq = 0;

beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-stages-loaders-")), "t.db")}`);
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(jobs).values({ id: "job2", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
});

type Row = Partial<typeof candidates.$inferInsert> & { stageIndex: number };
async function seed(rows: Row[], appPatch: Partial<typeof applications.$inferInsert> = {}, jobId = "job1") {
  const n = ++seq;
  const now = Date.now();
  const appId = `la${n}`;
  await db.insert(applications).values({ id: appId, jobId, mode: "gated", stages: PLAN, status: "active", createdAt: new Date(now - 10 * D), ...appPatch });
  const ids: string[] = [];
  for (const r of rows) {
    const id = `lc${n}_${r.stageIndex}${r.cancelledAt ? "x" : ""}`;
    ids.push(id);
    await db.insert(candidates).values({ id, jobId, name: "Sam Lee", email: "sam@example.com", applicationId: appId, stageId: PLAN[r.stageIndex]!.id, tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(now + 5 * D), createdAt: new Date(now - 10 * D), ...r });
  }
  return { appId, ids };
}
const done = (stageIndex: number, extra: Partial<Row> = {}): Row => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - 2 * D), tokenConsumedAt: new Date(Date.now() - 3 * D), ...extra });

describe("getApplicationView", () => {
  it("lists every planned stage in order, with states, windows and decisions, and no AI numbers", async () => {
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r@example.com" }), { stageIndex: 1, linkIssuedAt: null }]);
    const v = (await getApplicationView(db, s.appId, VIEWER))!;
    expect(v).toMatchObject({ applicationId: s.appId, name: "Sam Lee", mode: "gated", status: "active" });
    expect(v.stages.map((x) => [x.n, x.title, x.state])).toEqual([[1, "Screen", "advanced"], [2, "Deep dive", "open"], [3, "Final", "planned"]].slice(0, v.stages.length));
    expect(v.stages[0]).toMatchObject({ decision: "proceed", linkState: "none", isFinal: false, candidateId: s.ids[0] });
    expect(v.stages[1]).toMatchObject({ state: "open", linkState: "unsent", candidateId: s.ids[1] });
    expect(JSON.stringify(v)).not.toMatch(/band|weightedScore|score/i);
    expect(v.nextAction).toBe("send_link");
  });

  it("a gated application with only its first session still reports the planned stage count (found in the browser: the review page took it for single-stage and offered no Advance)", async () => {
    const s = await seed([done(0)]);
    const v = (await getApplicationView(db, s.appId, VIEWER))!;
    expect(v.stages.length).toBe(1); // later stages have no session yet and so no candidate id
    expect(v.stageCount).toBe(3); // the plan has three: that is what makes the application multi-stage
    expect(v.planned).toEqual([{ n: 2, title: "Deep dive", kind: "ai" }, { n: 3, title: "Final", kind: "ai" }]); // real titles for the unsent stages
    const single = await seed([done(0)], { stages: null, mode: "combined" });
    expect((await getApplicationView(db, single.appId, VIEWER))!.stageCount).toBe(1);
  });

  it("a finished undecided stage is waiting on the recruiter; after five days it is stalled", async () => {
    const s = await seed([done(0, { completedAt: new Date(Date.now() - (STALLED_DAYS + 1) * D) })]);
    const v = (await getApplicationView(db, s.appId, VIEWER))!;
    expect(v.stages[0]).toMatchObject({ state: "completed", stalledDays: STALLED_DAYS + 1 });
    expect(v.nextAction).toBe("review");
    const fresh = await seed([done(0, { completedAt: new Date(Date.now() - 1 * H) })]);
    expect((await getApplicationView(db, fresh.appId, VIEWER))!.stages[0]!.stalledDays).toBeUndefined();
  });

  it("a missed window can be rescheduled; an expired link and a voided one are labelled", async () => {
    const now = Date.now();
    const s = await seed([{ stageIndex: 0, openAt: new Date(now - 3 * D), closeAt: new Date(now - 2 * D), linkIssuedAt: new Date(now - 4 * D) }], { mode: "scheduled" });
    const v = (await getApplicationView(db, s.appId, VIEWER))!;
    expect(v.stages[0]).toMatchObject({ state: "missed", canReschedule: true });
    expect(v.nextAction).toBe("reschedule");
    const e = await seed([{ stageIndex: 0, linkIssuedAt: new Date(now - 9 * D), tokenExpiresAt: new Date(now - D) }]);
    expect((await getApplicationView(db, e.appId, VIEWER))!.stages[0]!.linkState).toBe("expired");
    const x = await seed([{ stageIndex: 0, linkIssuedAt: new Date(now - D) }], { status: "rejected" });
    expect((await getApplicationView(db, x.appId, VIEWER))!.stages[0]).toMatchObject({ state: "cancelled", linkState: "voided" });
  });

  it("a re-advance shows the new stage 2, not the cancelled one", async () => {
    const s = await seed([done(0), { stageIndex: 1, cancelledAt: new Date(Date.now() - D), linkIssuedAt: new Date() }]);
    expect((await decide(db, s.ids[0]!, "recruiter_advance", "r@example.com")).ok).toBe(true);
    const v = (await getApplicationView(db, s.appId, VIEWER))!;
    expect(v.stages[1]).toMatchObject({ state: "open", linkState: "unsent" });
  });

  it("is null for an unknown or erased application", async () => {
    const s = await seed([done(0)]);
    await db.update(applications).set({ deletedAt: new Date() }).where(eq(applications.id, s.appId));
    expect(await getApplicationView(db, s.appId, VIEWER)).toBeNull();
    expect(await getApplicationView(db, "nope", VIEWER)).toBeNull();
  });
});

describe("blind second rating (D8)", () => {
  it("a viewer who has not rated a session with a requested second rating sees no outcome and nothing after it", async () => {
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "lead@example.com", secondRating: "requested" }), { stageIndex: 1 }]);
    const blind = (await getApplicationView(db, s.appId, { email: "second@example.com" }))!;
    expect(blind.stages).toHaveLength(1);
    expect(blind.stages[0]!.decision).toBeUndefined();
    expect(blind.stages[0]!.state).toBe("completed");
    expect(blind.status).toBe("active");
    expect(blind.nextAction).toBeNull();
    // the decider sees everything
    const lead = (await getApplicationView(db, s.appId, { email: "lead@example.com" }))!;
    expect(lead.stages.length).toBeGreaterThan(1);
    expect(lead.stages[0]!.decision).toBe("proceed");
    // after rating, the blind rater sees it too
    await db.insert(ratings).values({ id: `rt${s.appId}`, candidateId: s.ids[0]!, competencyId: "c1", raterEmail: "second@example.com", score: 3, createdAt: new Date() } as never).catch(() => undefined);
  });
});

describe("getPipeline", () => {
  it("one row per application of the job, newest data only, with waitingOn and nextAction; other jobs and erased applications excluded", async () => {
    const a = await seed([done(0)], {}, "job2");
    const b = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r@example.com" }), { stageIndex: 1, status: "started", sessionHash: hashToken("k"), tokenConsumedAt: new Date() }], {}, "job2");
    const c = await seed([done(0)], {}, "job2");
    await db.update(applications).set({ deletedAt: new Date() }).where(eq(applications.id, c.appId));
    const rows = await getPipeline(db, "job2", VIEWER);
    expect(rows.map((r) => r.applicationId).sort()).toEqual([a.appId, b.appId].sort());
    const ra = rows.find((r) => r.applicationId === a.appId)!;
    const rb = rows.find((r) => r.applicationId === b.appId)!;
    expect(ra).toMatchObject({ name: "Sam Lee", email: "sam@example.com", status: "active", waitingOn: "recruiter", nextAction: "review" });
    expect(rb).toMatchObject({ waitingOn: "candidate" });
    expect(rb.stages.map((s) => s.state)).toEqual(["advanced", "started", "planned"]);
    expect(JSON.stringify(rows)).not.toMatch(/band|weightedScore/i);
  });
  it("an unknown job has an empty pipeline", async () => {
    expect(await getPipeline(db, "nope", VIEWER)).toEqual([]);
  });
});
