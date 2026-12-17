// A turn that outlives its lock must not release the lock of the turn that replaced it.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { acquireTurnLock, releaseTurnLock } from "@/lib/interview/engine";
import { publishedJob } from "../helpers/interview";

const LOCK_LIFETIME_MS = 120_000;
let db: Db;
const t0 = new Date();

beforeAll(async () => {
  db = await openDb(":memory:");
  await db.insert(jobs).values(publishedJob("job1", { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 }, t0));
});

describe("turn lock ownership", () => {
  it("an expired turn's release leaves the newer turn's lock in place", async () => {
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0 });
    await db.update(candidates).set({ status: "started" }).where(eq(candidates.id, candidate.id));
    const first = 1_000_000_000_000;
    const second = first + LOCK_LIFETIME_MS + 10_000;
    expect(await acquireTurnLock(db, candidate.id, first)).toBe(true);
    expect(await acquireTurnLock(db, candidate.id, second)).toBe(true);
    await releaseTurnLock(db, candidate.id, first);
    expect(await acquireTurnLock(db, candidate.id, second + 1_000)).toBe(false);
    await releaseTurnLock(db, candidate.id, second);
    expect(await acquireTurnLock(db, candidate.id, second + 2_000)).toBe(true);
  });
});
