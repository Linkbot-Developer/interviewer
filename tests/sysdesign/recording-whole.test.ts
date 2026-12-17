// Interview recording: the whole interview saved as one MP4 from its processed pieces, with ffmpeg on the disk store.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { candidates } from "@/lib/db/schema";
import { processPiece } from "@/lib/recording/process";
import { isWholeFilePath, wholeFilePath } from "@/lib/recording/store-paths";
import { saveDueWholes, saveWhole } from "@/lib/recording/whole";
import { deleteCandidateData } from "@/lib/retention";
import { db, dir, ff, make, startedCandidate, store, storeRoot, t0, uploadPiece, useRecordingDb } from "./recording-fixture";

useRecordingDb();

describe.skipIf(!ff)("the whole interview as one MP4", () => {
  /** A camera track and one sound track that mixes the candidate's voice (300 Hz) with the interviewer's (1000 Hz). */
  const mixed = () => {
    const file = path.join(dir, "mixed.mp4");
    if (!existsSync(file))
      make([
        ...["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000"],
        ...["-filter_complex", "[1:a][2:a]amix=inputs=2:normalize=0[a]", "-map", "0:v", "-map", "[a]", "-t", "6", "-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", file],
      ]);
    return file;
  };
  const ffInfo = (file: string, ...args: string[]) => spawnSync(ff!, ["-hide_banner", "-nostdin", "-i", file, ...args], { encoding: "utf8" }).stderr;
  const describeFile = (file: string) => {
    const info = ffInfo(file);
    const [, h, m, s] = /Duration: (\d+):(\d+):([\d.]+)/.exec(info)!;
    return {
      seconds: Number(h) * 3600 + Number(m) * 60 + Number(s),
      video: [...info.matchAll(/Stream #0:\d+[^\n]*Video: ([a-z0-9]+)[^\n]*?, (\d+x\d+)/g)].map((v) => `${v[1]} ${v[2]}`),
      audio: [...info.matchAll(/Stream #0:\d+[^\n]*Audio: ([a-z0-9]+)/g)].map((a) => a[1]),
    };
  };
  /** Mean loudness, in dB, of a narrow band around one frequency. */
  const level = (file: string, hz: number) => Number(/mean_volume: (-?[\d.]+) dB/.exec(ffInfo(file, "-vn", "-af", `bandpass=f=${hz}:width_type=h:w=60,volumedetect`, "-f", "null", "-"))![1]);
  const local = (key: string) => path.join(storeRoot(), key);

  /** A candidate whose pieces were recorded back to back, from t0, each processed. */
  async function recorded(files: { file: string; seconds: number; hasVideo?: boolean }[]) {
    const c = await startedCandidate();
    let at = t0.getTime();
    const ids: string[] = [];
    for (const f of files) {
      at += f.seconds * 1000;
      const id = await uploadPiece(c.id, f.file, "mp4", { endedAt: new Date(at), hasVideo: f.hasVideo ?? true });
      expect(await processPiece(db, id)).toBe("ready");
      ids.push(id);
    }
    return { c, ids };
  }
  const end = (cid: string) => db.update(candidates).set({ status: "completed", completedAt: new Date() }).where(eq(candidates.id, cid));

  it("is made once the interview has ended: one video and one sound track holding both voices, index first, copied not converted", async () => {
    const { c, ids } = await recorded([
      { file: mixed(), seconds: 6 },
      { file: mixed(), seconds: 6 },
    ]);
    expect(await saveWhole(db, c.id)).toEqual({ state: "waiting", key: wholeFilePath(c.id, ids) });
    expect((await store().list(`rec/${c.id}/`)).filter(isWholeFilePath)).toEqual([]);

    await end(c.id);
    const { state, key } = await saveWhole(db, c.id);
    expect(state).toBe("saved");
    expect(key).toBe(wholeFilePath(c.id, ids));
    const file = describeFile(local(key!));
    expect(file.video).toEqual(["h264 320x180"]);
    expect(file.audio).toEqual(["aac"]);
    expect(file.seconds).toBeGreaterThan(11.5);
    expect(file.seconds).toBeLessThan(12.6);
    const quiet = level(local(key!), 2500);
    expect(level(local(key!), 300)).toBeGreaterThan(quiet + 20);
    expect(level(local(key!), 1000)).toBeGreaterThan(quiet + 20);
    const bytes = readFileSync(local(key!));
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));

    const written = statSync(local(key!)).mtimeMs;
    expect(await saveWhole(db, c.id)).toEqual({ state: "current", key });
    expect(statSync(local(key!)).mtimeMs).toBe(written);
  });

  it("a piece that arrives late gives a new file and the old one is deleted; erasing the candidate deletes the file", async () => {
    const { c, ids } = await recorded([{ file: mixed(), seconds: 6 }]);
    await end(c.id);
    const first = (await saveWhole(db, c.id)).key!;
    const late = await uploadPiece(c.id, mixed(), "mp4", { endedAt: new Date(t0.getTime() + 12_000) });
    expect((await saveWhole(db, c.id)).state).toBe("waiting");
    expect(await processPiece(db, late)).toBe("ready");
    const { state, key } = await saveWhole(db, c.id);
    expect(state).toBe("saved");
    expect(key).toBe(wholeFilePath(c.id, [...ids, late]));
    expect(existsSync(local(first))).toBe(false);
    expect(describeFile(local(key!)).seconds).toBeGreaterThan(11.5);

    await deleteCandidateData(db, c.id, "test", "candidate asked");
    expect(existsSync(local(key!))).toBe(false);
  });

  it("pieces that differ (one recorded without the camera) are converted to one picture size and joined", async () => {
    const voice = path.join(dir, "voice.mp4");
    make(["-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100", "-t", "4", "-c:a", "aac", voice]);
    const { c } = await recorded([
      { file: mixed(), seconds: 6 },
      { file: voice, seconds: 4, hasVideo: false },
    ]);
    await end(c.id);
    const { state, key } = await saveWhole(db, c.id);
    expect(state).toBe("saved");
    const file = describeFile(local(key!));
    expect(file.video).toEqual(["h264 640x360"]);
    expect(file.audio).toEqual(["aac"]);
    expect(file.seconds).toBeGreaterThan(9.5);
    expect(file.seconds).toBeLessThan(10.6);
  });

  it("the maintenance job makes the file of an interview that ended without it, once", async () => {
    const { c, ids } = await recorded([{ file: mixed(), seconds: 6 }]);
    await end(c.id);
    expect(await saveDueWholes(db, { limit: 5 })).toBe(1);
    expect(existsSync(local(wholeFilePath(c.id, ids)))).toBe(true);
    expect(await saveDueWholes(db, { limit: 5 })).toBe(0);
  });
});
