// Interview recording: the gate (nothing records until legal sign-off and a ready server), the notice, the marker of a
// browser that cannot record, the deletion queue and lost pieces.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as W from "@/components/candidate/wording";
import { blobDeletions, candidates, recordingPieces } from "@/lib/db/schema";
import { recordingReadiness, sessionRecords } from "@/lib/recording/availability";
import { flushDeletions, markLostPieces, queueDeletion, recordingPathsFor } from "@/lib/recording/erase";
import { loadRecording } from "@/lib/recording/review";
import { pieceRawPath } from "@/lib/recording/store-paths";
import { noticeVersionFor, noticeVersionOf, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";
import { db, nextSeq, pieceRow, startedCandidate, t0, useRecordingDb } from "./recording-fixture";

useRecordingDb();

describe("the gate and the notice", () => {
  const withEnv = async (vars: Record<string, string | undefined>, run: () => unknown) => {
    const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    const set = (v: Record<string, string | undefined>) => Object.entries(v).forEach(([k, x]) => (x === undefined ? delete process.env[k] : (process.env[k] = x)));
    set(vars);
    try {
      await run();
    } finally {
      set(before);
    }
  };
  const ready = { RECORDING_APPROVED_AT: "2026-11-01", ELEVENLABS_API_KEY: "test-key", FFMPEG_SHIPPED: "1" };
  const noSpeech = { ELEVENLABS_API_KEY: undefined, AI_GATEWAY_API_KEY: undefined, VERCEL_OIDC_TOKEN: undefined };

  it("nothing records without legal sign-off; the reason is plain and the setting is named apart from it", () =>
    withEnv({ ...ready, RECORDING_APPROVED_AT: undefined }, () => {
      expect(recordingReadiness().approved).toBe(false);
      expect(recordingReadiness().missing).toEqual([{ reason: "legal sign-off is not recorded", settings: "RECORDING_APPROVED_AT" }]);
      expect(sessionRecords("ai")).toBe(false);
    }));
  it("once the server is ready every AI interview is recorded, with no per-job switch; a meeting never is", () =>
    withEnv(ready, () => {
      expect(recordingReadiness()).toMatchObject({ ready: true, missing: [] });
      expect(sessionRecords("ai")).toBe(true);
      expect(sessionRecords("meeting")).toBe(false);
    }));
  it("the notice a candidate agrees to says the interview is recorded exactly when the server will record it", async () => {
    const c = await startedCandidate();
    await withEnv(ready, async () => expect(await noticeVersionFor(db, c)).toContain("#rec.1.disk"));
    await withEnv({ ...ready, ...noSpeech }, async () => expect(await noticeVersionFor(db, c)).not.toContain("#rec."));
  });
  it("an unrecorded session's notice version is exactly today's; a recorded one says so, with the stage suffix last", () => {
    expect(noticeVersionOf("ai", false)).toBe(noticeVersionOf("ai", false, false));
    const rec = noticeVersionOf("ai", true, true);
    expect(rec).toContain("#rec.1.disk");
    expect(rec.endsWith(STAGES_NOTICE_SUFFIX)).toBe(true);
    expect(noticeVersionOf("meeting", false, true)).toBe(noticeVersionOf("meeting", false, false));
  });
  it("the recorded wording never says that video or audio is not saved, and the default wording is unchanged", () => {
    const ctx = { agency: "{agency}", days: 30, contact: null };
    const recorded = [
      ...W.captured(true).map((c) => c.text),
      W.IN_SHORT_MEDIA_RECORDED,
      W.whoSeesResult({ ...ctx, recorded: true }),
      W.keptFor({ ...ctx, recorded: true }).lead,
      W.flat(W.retentionAndRights({ ...ctx, recorded: true })),
      W.flat(W.stageRetentionAndRights({ ...ctx, recorded: true })),
      W.choiceStop(true),
    ].join(" ");
    expect(recorded).not.toMatch(/not save|not sent anywhere|did not save|does not store/i);
    expect(recorded).toMatch(/recorded/);
    expect(W.captured(false)).toBe(W.CAPTURED);
    expect(W.flat(W.retentionAndRights(ctx))).toContain("We did not save any video or audio.");
    expect(W.choiceStop(undefined)).toBe(W.CHOICE_STOP);
  });
});

describe("a browser that cannot record", () => {
  it("leaves a marker the review page reads, with no file to play or delete", async () => {
    const c = await startedCandidate();
    await db.insert(recordingPieces).values({ id: `unrec${nextSeq()}`, candidateId: c.id, seq: 0, state: "unrecorded", createdAt: t0 });
    expect(await loadRecording(db, c.id)).toMatchObject({ placed: [], pending: 0, missing: 0, unrecorded: true });
    expect(await recordingPathsFor(db, [c.id])).toEqual([]);
  });
});

describe("deletion queue and lost pieces", () => {
  it("a queued deletion is idempotent and goes when it is due", async () => {
    const queued = () => db.select().from(blobDeletions).where(eq(blobDeletions.path, "rec/nobody/x.m4s"));
    await queueDeletion(db, ["rec/nobody/x.m4s", "rec/nobody/x.m4s", null], 60_000, new Date(0));
    expect(await queued()).toHaveLength(1);
    await flushDeletions(db, { now: new Date(1_000) });
    expect(await queued()).toHaveLength(1);
    await flushDeletions(db, { now: new Date(120_000) });
    expect(await queued()).toHaveLength(0);
  });
  it("a piece that never arrived after the interview ended becomes lost", async () => {
    const c = await startedCandidate();
    const ended = new Date(Date.now() - 60_000);
    const id = `open${nextSeq()}`;
    await db.update(candidates).set({ status: "completed", completedAt: ended }).where(eq(candidates.id, c.id));
    await db.insert(recordingPieces).values({ id, candidateId: c.id, seq: 0, rawPath: pieceRawPath(c.id, id, "mp4"), mime: "video/mp4", state: "open", createdAt: ended });
    expect(await markLostPieces(db, new Date(ended.getTime() + 5 * 60_000))).toBe(0);
    expect(await markLostPieces(db, new Date(ended.getTime() + 11 * 60_000))).toBe(1);
    expect((await pieceRow(id)).state).toBe("lost");
  });
});
