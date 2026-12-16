// A very long meeting must import completely, not fail on the database's limit of bound variables per statement.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { count, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { importTranscript } from "@/lib/meetings/import";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import type { TranscriptSegment } from "@/lib/meetings/transcript-types";

let db: Db;
const t0 = new Date("2026-03-02T09:00:00Z");

beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-large-")), "test.db")}`);
  const job = { title: "Finance Lead", description: "Billing.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: t0, updatedAt: t0 });
  await db.update(settings).set({ transcriptProviders: ["lark"] }).where(eq(settings.id, 1));
});

describe("importTranscript size", () => {
  it("imports 5000 alternating turns", async () => {
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0, meeting: { provider: "lark", ref: null, at: t0 } });
    await db.update(candidates).set({ consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion() }).where(eq(candidates.id, candidate.id));
    const segments: TranscriptSegment[] = Array.from({ length: 5000 }, (_, i) => ({ speaker: i % 2 ? "Sam Lee" : "Rita", startMs: i * 5000, text: `Line ${i}` }));
    const fresh = (await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!;
    const r = await importTranscript(db, { candidate: fresh, segments, candidateSpeaker: "Sam Lee", source: "file", enabled: ["lark"], actor: "test", now: t0 });
    expect(r.ok).toBe(true);
    const [n] = await db.select({ n: count() }).from(turns).where(eq(turns.candidateId, candidate.id));
    expect(n?.n).toBe(5000);
  });
});
