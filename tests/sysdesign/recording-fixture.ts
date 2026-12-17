// Shared setup for the recording tests: a disk recording store in a temporary folder, ffmpeg, and an in-memory database with job1.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, recordingPieces } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { ffmpegPath } from "@/lib/recording/ffmpeg";
import { getStore } from "@/lib/recording/store";
import { pieceRawPath } from "@/lib/recording/store-paths";

export const dir = mkdtempSync(path.join(tmpdir(), "rec-test-"));
process.env.RECORDING_STORE = "disk";
process.env.RECORDING_DIR = path.join(dir, "store");
process.env.SESSION_SECRET ||= "recording-test-secret-recording-test-secret-0123456789";

export const ff = ffmpegPath();
export const make = (args: string[]) => execFileSync(ff!, ["-hide_banner", "-v", "error", "-y", ...args]);
export const store = () => getStore()!;
export const storeRoot = () => process.env.RECORDING_DIR!;
export const t0 = new Date("2026-12-01T10:00:00Z");

export let db: Db;
let n = 0;
export const nextSeq = () => ++n;

/** Opens an in-memory database holding job1 before the file's tests, and removes the temporary folder after them. */
export function useRecordingDb() {
  beforeAll(async () => {
    db = await openDb(":memory:");
    const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };
    await db.insert(jobs).values({ id: "job1", ...jobIn, language: "en-US", status: "published", guide: templateGuide(jobIn), createdAt: t0, updatedAt: t0 });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
}

export async function startedCandidate() {
  const { candidate: c } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${nextSeq()}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "started", recording: "on" }).where(eq(candidates.id, c.id));
  return c;
}

/** Puts a raw upload of the file in the store with its piece row in the "uploaded" state, and returns the piece id. */
export async function uploadPiece(cid: string, file: string, ext: "mp4" | "webm", extra: Partial<typeof recordingPieces.$inferInsert> = {}) {
  const seq = nextSeq();
  const id = `p${seq}x${Date.now().toString(36)}`;
  const raw = pieceRawPath(cid, id, ext);
  await store().write(raw, file, `video/${ext}`);
  await db.insert(recordingPieces).values({ id, candidateId: cid, seq, rawPath: raw, mime: `video/${ext}`, hasVideo: true, state: "uploaded", endedAt: new Date(t0.getTime() + 60_000), createdAt: t0, ...extra });
  return id;
}

export const pieceRow = async (id: string) => (await db.select().from(recordingPieces).where(eq(recordingPieces.id, id)))[0]!;
