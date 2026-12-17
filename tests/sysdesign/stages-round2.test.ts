// A multi-stage application is one person in every count, queue, agreement cluster and audit pseudonym; combined and legacy sessions count as before.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => (await import("./stages-round2-fixture")).db }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getRecruiter: async () => ({ email: "first@example.com", userId: null, role: "admin" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }), headers: async () => new Headers() }));

import { applicationPseudonym, candidatePseudonym } from "@/lib/audit";
import { candidates } from "@/lib/db/schema";
import { collectPairs } from "@/lib/review/agreement-pairs";
import { secondRatingQueue } from "@/lib/review/queue";
import { loadImportWaiting, loadJobCounts, loadJobPeople } from "@/lib/stages/rollup";
import { addJob, app, blind, comps, db, done, first, openRound2Db, plan, rate, session, type Over } from "./stages-round2-fixture";

beforeAll(openRound2Db);

describe("counts: distinct applications", () => {
  it("three stage sessions are one invited person; completed only when the last stage is completed", async () => {
    const a = await app("job3");
    await session("job3", a, 0, done);
    await session("job3", a, 1, done);
    const last = await session("job3", a, 2, { status: "invited" });
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 1, completed: 0 });
    await db.update(candidates).set({ status: "completed", completedAt: new Date() }).where(eq(candidates.id, last.id));
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 1, completed: 1 });
  });

  it("a replaced (cancelled) last-stage session does not make the person complete", async () => {
    const a = await app("job3");
    await session("job3", a, 0, done);
    await session("job3", a, 2, { ...done, cancelledAt: new Date() });
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 2, completed: 1 });
  });

  it("combined and legacy sessions count one each, as the dashboard did", async () => {
    const a = await app("jobc", "combined");
    await session("jobc", a, 0, done);
    await session("jobc", null, 0, done);
    await session("jobc", null, 0, { status: "invited" });
    expect((await loadJobCounts(db)).get("jobc")).toEqual({ invited: 3, completed: 2 });
  });

  it("erased rows are not counted", async () => {
    const a = await app("jobc", "combined");
    await session("jobc", a, 0, { ...done, deletedAt: new Date() });
    expect((await loadJobCounts(db)).get("jobc")).toEqual({ invited: 3, completed: 2 });
  });
});

describe("the job's people: one strip per application", () => {
  it("a 3-stage application is one staged row with three stages; plain sessions list apart", async () => {
    await addJob("jobp", true);
    const a = await app("jobp");
    const s0 = await session("jobp", a, 0, done);
    await session("jobp", a, 1, { status: "invited" });
    await session("jobp", a, 2, { status: "invited" });
    const legacy = await session("jobp", null, 0, done);
    const people = await loadJobPeople(db, "jobp", first);
    expect(people.staged).toHaveLength(1);
    expect(people.staged[0]!.applicationId).toBe(a);
    expect(people.staged[0]!.stages).toHaveLength(3);
    expect(people.plain).toEqual([legacy.id]);
    expect(people.plain).not.toContain(s0.id);
    expect(people.staged.length + people.plain.length).toBe(2);
  });
});

describe("second-rating queue: stage label, no total", () => {
  it("a stage session carries its stage number and title; a plain one has none", async () => {
    const a = await app("job3");
    const s1 = await session("job3", a, 1, { ...done, secondRating: "requested", secondRatingDraw: 0.01 });
    const legacy = await session("job3", null, 0, { ...done, secondRating: "requested", secondRatingDraw: 0.01 });
    const q = await secondRatingQueue(db, blind);
    const mine = q.filter((x) => x.candidateId === s1.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.stage).toEqual({ n: 2, title: plan[1]!.title });
    expect(Object.keys(mine[0]!.stage!).sort()).toEqual(["n", "title"]);
    const plain = q.find((x) => x.candidateId === legacy.id)!;
    expect("stage" in plain).toBe(false);
  });
});

describe("import-waiting uses the derived state", () => {
  const meeting = (): Over => ({ kind: "meeting", meetingProvider: "zoom", consentAt: new Date(Date.now() - 1000), status: "invited" });
  it("lists a waiting meeting session with its stage label, and drops one whose application was rejected", async () => {
    const a = await session("job3", await app("job3"), 0, meeting());
    const b = await session("job3", await app("job3", "gated", "rejected"), 0, meeting());
    const plain = await session("jobc", null, 0, meeting());
    const items = await loadImportWaiting(db);
    const ids = items.map((i) => i.candidateId);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(items.find((i) => i.candidateId === a.id)!.stage).toEqual({ n: 1, title: plan[0]!.title });
    expect(items.find((i) => i.candidateId === plain.id)!.stage).toBeNull();
  });

  it("a replaced (cancelled) session and an imported one are not waiting", async () => {
    const a = await app("job3");
    const x = await session("job3", a, 0, { ...meeting(), cancelledAt: new Date() });
    const y = await session("job3", a, 0, { ...meeting(), transcriptImportedAt: new Date() });
    const ids = (await loadImportWaiting(db)).map((i) => i.candidateId);
    expect(ids).not.toContain(x.id);
    expect(ids).not.toContain(y.id);
  });
});

describe("agreement report clusters by application", () => {
  it("every pair of a 3-stage application belongs to ONE cluster (the application), never to a session", async () => {
    await addJob("jobagree", true);
    const a = await app("jobagree");
    const sessions = [await session("jobagree", a, 0, done), await session("jobagree", a, 1, done), await session("jobagree", a, 2, done)];
    const t = Date.now();
    for (const [i, s] of sessions.entries()) {
      for (const id of comps(i)) {
        await rate(s, id, first.email, "first", 4, t + i);
        await rate(s, id, blind.email, "second", 3, t + i + 1);
      }
    }
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    const ids = new Set(sessions.map((s) => s.id));
    const ofThem = rows.filter((r) => r.candidate === a || ids.has(r.candidate));
    expect(ofThem.length).toBe(comps(0).length + comps(1).length + comps(2).length);
    expect(new Set(ofThem.map((r) => r.candidate))).toEqual(new Set([a]));
  });

  it("a competency repeated in two stages counts once for that person (the earliest stage's pair)", async () => {
    await addJob("jobdup", true);
    const a = await app("jobdup");
    const s0 = await session("jobdup", a, 0, done);
    const s1 = await session("jobdup", a, 1, done);
    const shared = comps(0)[0]!;
    const t = Date.now();
    await rate(s1, shared, first.email, "first", 1, t);
    await rate(s0, shared, first.email, "first", 5, t + 5);
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    const own = rows.filter((r) => r.candidate === a && r.competencyId === shared);
    expect(own).toHaveLength(1);
    expect(own[0]!.first).toBe(5);
  });

  it("a plain session, and a combined application's session, stay their own cluster", async () => {
    const legacy = await session("jobc", null, 0, done);
    const combined = await session("jobc", await app("jobc", "combined"), 0, done);
    await rate(legacy, comps(0)[0]!, first.email, "first", 4);
    await rate(combined, comps(0)[0]!, first.email, "first", 4);
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    expect(rows.some((r) => r.candidate === legacy.id)).toBe(true);
    expect(rows.some((r) => r.candidate === combined.id)).toBe(true);
  });
});

describe("audit pseudonym by application", () => {
  it("every stage session of a person shares one pseudonym; without an application it is the candidate's, unchanged", () => {
    const a = candidatePseudonym("s-a", "app-1");
    expect(candidatePseudonym("s-b", "app-1")).toBe(a);
    expect(applicationPseudonym("app-1")).toBe(a);
    expect(candidatePseudonym("s-a", "app-2")).not.toBe(a);
    expect(candidatePseudonym("s-a")).toBe(candidatePseudonym("s-a", null));
    expect(candidatePseudonym("s-a")).not.toBe(a);
    expect(a).toMatch(/^erased_[\w-]{22}$/);
    expect(a).not.toContain("app-1");
  });
});
