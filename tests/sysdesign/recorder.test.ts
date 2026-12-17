// The candidate's browser side of recording, with MediaRecorder, the audio graph and the server stubbed: what reaches the
// server, and what the closing page is told, when the browser or the network lets the recording down.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeRecorder {
  static fail: "construct" | "start" | null = null;
  static isTypeSupported = (type: string) => type === "video/mp4";
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  private stopListeners: (() => void)[] = [];
  constructor() {
    if (FakeRecorder.fail === "construct") throw new Error("NotSupportedError");
  }
  start() {
    if (FakeRecorder.fail === "start") throw new Error("NotSupportedError");
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["piece bytes"]) });
      this.onstop?.();
      for (const listener of this.stopListeners) listener();
    });
  }
  addEventListener(_type: "stop", listener: () => void) {
    this.stopListeners.push(listener);
  }
}

const track = (kind: string) => ({ kind });
const stream = { getVideoTracks: () => [track("video")], getAudioTracks: () => [track("audio")] } as unknown as MediaStream;
const ctx = {
  createMediaStreamDestination: () => ({ stream: { getAudioTracks: () => [track("audio")] } }),
  createMediaStreamSource: () => ({ connect() {} }),
} as unknown as AudioContext;

/** The server: each registration answers with the next of `registrations` (true: registered, false: a failed request). */
function server(registrations: boolean[]) {
  const calls: string[] = [];
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/api/interview/recording/piece") {
        const ok = registrations[n++] ?? false;
        if (!ok) throw new TypeError("Load failed");
        return Response.json({ pieceId: `p${n}`, upload: "disk", path: `rec/c1/p${n}.mp4` });
      }
      return Response.json({ ok: true });
    }),
  );
  return calls;
}

async function load() {
  vi.resetModules();
  return import("@/lib/recording/recorder");
}

beforeEach(() => {
  FakeRecorder.fail = null;
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("MediaStream", class {});
});
afterEach(() => vi.unstubAllGlobals());

describe("a browser that cannot start a recorder", () => {
  it.each(["construct", "start"] as const)("records nothing, tells the server so the review page can say why, and the closing page says it was not saved (%s fails)", async (fail) => {
    FakeRecorder.fail = fail;
    const calls = server([true]);
    const { InterviewRecorder, recorderStatus } = await load();
    expect(InterviewRecorder.create(ctx, stream)).toBeNull();
    expect(recorderStatus.get().state).toBe("unsaved");
    expect(calls).toEqual(["POST /api/interview/recording/unrecorded"]);
  });

  it("a browser without MediaRecorder tells the server too", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    const calls = server([true]);
    const { InterviewRecorder } = await load();
    expect(InterviewRecorder.create(ctx, stream)).toBeNull();
    expect(calls).toEqual(["POST /api/interview/recording/unrecorded"]);
  });
});

describe("registering a piece", () => {
  it("a piece whose registration failed when it started is registered again when it ends, then uploaded", async () => {
    const calls = server([false, true]);
    const { InterviewRecorder, recorderStatus } = await load();
    const recorder = InterviewRecorder.create(ctx, stream);
    expect(recorder).not.toBeNull();
    await recorder!.finish();
    expect(calls).toContain("PUT /api/interview/recording/upload?piece=p2");
    expect(calls).toContain("POST /api/interview/recording/complete");
    expect(recorderStatus.get().state).toBe("saved");
  });

  it("a piece the server never registered makes the closing page say part of the recording was not saved", async () => {
    const calls = server([false, false]);
    const { InterviewRecorder, recorderStatus } = await load();
    await InterviewRecorder.create(ctx, stream)!.finish();
    expect(calls.filter((c) => c.includes("/upload"))).toEqual([]);
    expect(recorderStatus.get().state).toBe("unsaved");
  });
});
