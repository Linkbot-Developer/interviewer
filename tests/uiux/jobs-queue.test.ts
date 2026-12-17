import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getInterrupted, getReviewQueue, nextToReview } from "@/components/jobs/review-queue";
import { getDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { tempDbFile } from "../helpers/app-db";
import { publishedJob } from "../helpers/interview";

const t = (day: number) => new Date(Date.UTC(2026, 11, day, 9, 0, 0));
const jobInput = { title: "Finance Lead", description: "Billing and reconciliation for a growing team.", seniority: "Senior", lengthMinutes: 30 };
let db: Db;
let seq = 0;

type Patch = Partial<typeof candidates.$inferInsert>;
async function person(jobId: string, patch: Patch) {
  seq += 1;
  const { candidate } = await createInvite(db, { jobId, name: `Person ${seq}`, email: `p${seq}@example.com`, ttlDays: 7, now: t(1) });
  if (Object.keys(patch).length > 0) await db.update(candidates).set(patch).where(eq(candidates.id, candidate.id));
  return candidate.id;
}

beforeAll(async () => {
  process.env.DATABASE_URL = `file:${tempDbFile("uiux-queue")}`;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  await db.insert(jobs).values([publishedJob("jobA", jobInput, t(1), { title: "Senior Frontend Engineer" }), publishedJob("jobB", jobInput, t(1))]);
});

describe("getReviewQueue", () => {
  it("lists completed, undecided candidates across jobs, oldest first, with job title, kind and report state", async () => {
    const late = await person("jobA", { status: "completed", completedAt: t(12), reportStatus: "ready", mode: "voice" });
    const early = await person("jobB", { status: "completed", completedAt: t(10), reportStatus: "failed", mode: "text" });
    const mid = await person("jobA", { status: "completed", completedAt: t(11), reportStatus: "pending" });
    const items = await getReviewQueue();
    const mine = items.filter((i) => [late, early, mid].includes(i.candidateId));
    expect(mine.map((i) => i.candidateId)).toEqual([early, mid, late]);
    expect(mine[0]).toMatchObject({ jobId: "jobB", jobTitle: "Finance Lead", kind: "ai", reportState: "failed", mode: "text", completedAt: t(10).getTime() });
    expect(mine[1]).toMatchObject({ jobTitle: "Senior Frontend Engineer", reportState: "pending" });
    expect(mine[2]).toMatchObject({ reportState: "ready", mode: "voice" });
  });

  it("leaves out decided, deleted, unfinished and interrupted interviews", async () => {
    const decided = await person("jobA", { status: "completed", completedAt: t(2), decision: "hold" });
    const deleted = await person("jobA", { status: "completed", completedAt: t(2), deletedAt: t(3) });
    const started = await person("jobA", { status: "started" });
    const invited = await person("jobA", {});
    const lost = await person("jobA", { status: "completed", completedAt: t(2), endedReason: "connection_lost" });
    const ids = (await getReviewQueue()).map((i) => i.candidateId);
    for (const id of [decided, deleted, started, invited, lost]) expect(ids).not.toContain(id);
  });

  it("keeps an interview that ended for another reason", async () => {
    const early = await person("jobA", { status: "completed", completedAt: t(4), endedReason: "completed" });
    expect((await getReviewQueue()).map((i) => i.candidateId)).toContain(early);
  });

  it("is oldest first and carries nothing about a score", async () => {
    const items = await getReviewQueue();
    const times = items.map((i) => i.completedAt);
    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(Object.keys(items[0]!)).not.toContain("band");
  });

  it("lists an imported meeting with kind meeting", async () => {
    const imported = await person("jobB", { kind: "meeting", meetingProvider: "zoom", consentAt: t(5), transcriptImportedAt: t(6), status: "completed", completedAt: t(6), reportStatus: "ready" });
    expect((await getReviewQueue()).find((i) => i.candidateId === imported)).toMatchObject({ kind: "meeting" });
  });
});

describe("nextToReview", () => {
  it("returns the next interview after this one, and how many are left", async () => {
    const queue = await getReviewQueue();
    expect(queue.length).toBeGreaterThan(2);
    const first = queue[0]!;
    const out = await nextToReview(first.candidateId);
    expect(out).toEqual({ nextId: queue[1]!.candidateId, left: queue.length - 1 });
  });

  it("goes back to the oldest remaining one after the last, and for an id that is not in the queue", async () => {
    const queue = await getReviewQueue();
    const last = queue[queue.length - 1]!;
    expect(await nextToReview(last.candidateId)).toEqual({ nextId: queue[0]!.candidateId, left: queue.length - 1 });
    expect(await nextToReview("no-such-id")).toEqual({ nextId: queue[0]!.candidateId, left: queue.length });
  });
});

describe("getInterrupted", () => {
  it("counts connection-lost interviews that still have no decision, per job", async () => {
    await person("jobA", { status: "completed", completedAt: t(7), endedReason: "connection_lost" });
    await person("jobA", { status: "completed", completedAt: t(7), endedReason: "connection_lost" });
    await person("jobB", { status: "completed", completedAt: t(7), endedReason: "connection_lost", decision: "reject" });
    const rows = await getInterrupted();
    const a = rows.find((r) => r.jobId === "jobA");
    expect(a?.title).toBe("Senior Frontend Engineer");
    expect(a?.count).toBeGreaterThanOrEqual(3);
    expect(rows.find((r) => r.jobId === "jobB")).toBeUndefined();
  });
});
