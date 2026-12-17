import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdaptiveStt, END_OF_SPEECH_MS, RecognitionHealth, WebSpeechStt, endOfSpeechMs, speechThreshold, type SttEngine, type SttHandlers } from "@/lib/voice/stt";

// Chromium forks without Google's speech service (Arc, Brave, Opera, Vivaldi) expose webkitSpeechRecognition
// but it never produces a word. These tests play the ways it fails against a fake recogniser.

type Fake = {
  started: number;
  aborted: number;
  onresult: ((e: unknown) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
let made: Fake[] = [];

class FakeRecognition implements Fake {
  started = 0;
  aborted = 0;
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: Fake["onresult"] = null;
  onerror: Fake["onerror"] = null;
  onend: Fake["onend"] = null;
  constructor() {
    made.push(this);
  }
  start() {
    this.started += 1;
  }
  stop() {}
  abort() {
    this.aborted += 1;
  }
}

const handlers = (): SttHandlers & { errors: string[]; finals: string[] } => {
  const errors: string[] = [];
  const finals: string[] = [];
  return { errors, finals, onInterim() {}, onFinal: (t) => void finals.push(t), onError: (m) => void errors.push(m) };
};

/** A result event whose list holds these transcripts in order: the last one interim, the others final. */
const said = (...parts: string[]) => ({
  resultIndex: 0,
  results: Object.assign({ length: parts.length }, parts.map((transcript, i) => ({ isFinal: i < parts.length - 1, 0: { transcript } }))),
});

beforeEach(() => {
  made = [];
  vi.useFakeTimers();
  vi.stubGlobal("window", { webkitSpeechRecognition: FakeRecognition });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function spyServer() {
  const calls = { started: 0, destroyed: 0 };
  const engine: SttEngine = { kind: "server", start: () => void (calls.started += 1), stop() {}, destroy: () => void (calls.destroyed += 1) };
  return { calls, make: () => engine };
}

describe("RecognitionHealth", () => {
  it("gives up after three instant endings with nothing heard", () => {
    const h = new RecognitionHealth();
    expect(h.ended(100)).toBe(false);
    expect(h.ended(100)).toBe(false);
    expect(h.ended(100)).toBe(true);
  });
  it("a normal long session ending resets the count", () => {
    const h = new RecognitionHealth();
    h.ended(100);
    h.ended(100);
    expect(h.ended(8000)).toBe(false);
    expect(h.ended(100)).toBe(false);
  });
  it("a result resets everything", () => {
    const h = new RecognitionHealth();
    h.ended(100);
    h.ended(100);
    h.heard();
    expect(h.ended(100)).toBe(false);
  });
  it("sound without a single result for six seconds is a deaf recogniser", () => {
    const h = new RecognitionHealth();
    let deaf = false;
    for (let t = 0; t < 6000; t += 250) deaf = h.level(250, true);
    expect(deaf).toBe(true);
  });
  it("short noises with silence between do not add up", () => {
    const h = new RecognitionHealth();
    let deaf = false;
    for (let i = 0; i < 100; i++) deaf = h.level(250, i % 4 === 0);
    expect(deaf).toBe(false);
  });
});

describe("speechThreshold", () => {
  it("is lower for a quiet room than the old fixed 0.035, never above it", () => {
    expect(speechThreshold(0.002)).toBeLessThan(0.035);
    expect(speechThreshold(0.002)).toBeGreaterThanOrEqual(0.01);
    expect(speechThreshold(0.5)).toBe(0.035);
  });
});

describe("browser recogniser that does not work (Arc and other forks)", () => {
  it("a network error hands over to server transcription", () => {
    const server = spyServer();
    const h = handlers();
    const engine = new AdaptiveStt((onUnusable) => new WebSpeechStt("en", h, { onUnusable }), server.make);
    engine.start();
    made[0]!.onerror?.({ error: "network" });
    expect(engine.kind).toBe("server");
    expect(server.calls.started).toBe(1);
    expect(h.errors).toEqual([]);
  });
  it("service-not-allowed and not-allowed hand over too", () => {
    for (const error of ["service-not-allowed", "not-allowed", "language-not-supported"]) {
      made = [];
      const server = spyServer();
      const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u }), server.make);
      engine.start();
      made[0]!.onerror?.({ error });
      expect(engine.kind, error).toBe("server");
    }
  });
  it("a recogniser that ends at once, again and again, hands over instead of looping forever", () => {
    const server = spyServer();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u }), server.make);
    engine.start();
    for (let i = 0; i < 3; i++) made[made.length - 1]!.onend?.();
    expect(engine.kind).toBe("server");
    expect(made.length).toBeLessThanOrEqual(3);
  });
  it("a recogniser that stays silent while the microphone is loud hands over", () => {
    const server = spyServer();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u, level: () => 0.2 }), server.make);
    engine.start();
    vi.advanceTimersByTime(6500);
    expect(engine.kind).toBe("server");
  });
  it("a recogniser that works is left alone, even with a loud room", () => {
    const server = spyServer();
    const h = handlers();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", h, { onUnusable: u, level: () => 0.2 }), server.make);
    engine.start();
    for (let t = 0; t < 40; t++) {
      made[0]!.onresult?.(said(`hello number ${t}`));
      vi.advanceTimersByTime(250);
    }
    expect(engine.kind).toBe("browser");
    expect(server.calls.started).toBe(0);
  });
  it("a normal session timeout restarts the recogniser quietly", () => {
    const server = spyServer();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u }), server.make);
    engine.start();
    vi.advanceTimersByTime(9000);
    made[0]!.onend?.();
    expect(engine.kind).toBe("browser");
    expect(made).toHaveLength(2);
  });
  it("after switching, stop and start go to the server engine", () => {
    const server = spyServer();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u }), server.make);
    engine.start();
    made[0]!.onerror?.({ error: "network" });
    engine.stop();
    engine.start();
    expect(server.calls.started).toBe(2);
  });
  it("does not switch while the candidate is not being listened to", () => {
    const server = spyServer();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", handlers(), { onUnusable: u }), server.make);
    engine.start();
    engine.stop();
    made[0]!.onerror?.({ error: "network" });
    expect(server.calls.started).toBe(0);
  });
  it("with no server engine the candidate is told, as before, and the loop stops", () => {
    const h = handlers();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", h, { onUnusable: u }), null);
    engine.start();
    made[0]!.onerror?.({ error: "network" });
    expect(h.errors[0]).toMatch(/lost its connection/);
    const before = made.length;
    made[0]!.onend?.();
    expect(made).toHaveLength(before);
  });
  it("with no server engine an instant-ending loop is reported, not left spinning", () => {
    const h = handlers();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", h, { onUnusable: u }), null);
    engine.start();
    for (let i = 0; i < 3; i++) made[made.length - 1]!.onend?.();
    expect(h.errors.length).toBe(1);
  });
  it("a deaf recogniser with no server engine is not stopped", () => {
    const h = handlers();
    const engine = new AdaptiveStt((u) => new WebSpeechStt("en", h, { onUnusable: u, level: () => 0.2 }), null);
    engine.start();
    vi.advanceTimersByTime(10000);
    expect(made[0]!.aborted).toBe(0);
    expect(h.errors).toEqual([]);
  });
});

describe("the pause that ends a spoken answer", () => {
  it("passes while Safari keeps delivering the same words, punctuated or not, during the silence", () => {
    const h = handlers();
    new WebSpeechStt("en", h).start();
    made[0]!.onresult?.(said("I led the migration"));
    for (let t = 1; t <= 10; t++) {
      vi.advanceTimersByTime(240);
      made[0]!.onresult?.(said(t % 2 ? "I led the migration." : "I led the migration"));
    }
    vi.advanceTimersByTime(END_OF_SPEECH_MS - 2400 - 1);
    expect(h.finals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.finals).toEqual(["I led the migration"]);
  });

  it("starts again with each new word, then reports everything heard, once", () => {
    const h = handlers();
    new WebSpeechStt("en", h).start();
    made[0]!.onresult?.(said("I led"));
    vi.advanceTimersByTime(2000);
    made[0]!.onresult?.(said("I led the migration"));
    vi.advanceTimersByTime(END_OF_SPEECH_MS - 1);
    expect(h.finals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.finals).toEqual(["I led the migration"]);
    vi.advanceTimersByTime(10_000);
    expect(h.finals).toHaveLength(1);
  });

  it("lasts proportionally longer for a candidate with extra time", () => {
    expect(endOfSpeechMs(100)).toBe(END_OF_SPEECH_MS);
    expect(endOfSpeechMs(150)).toBe(3750);
    const h = handlers();
    new WebSpeechStt("en", h, { pauseMs: endOfSpeechMs(150) }).start();
    made[0]!.onresult?.(said("Yes"));
    vi.advanceTimersByTime(3749);
    expect(h.finals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.finals).toEqual(["Yes"]);
  });

  it("keeps what an ended recogniser session heard when the browser starts a new one", () => {
    const h = handlers();
    new WebSpeechStt("en", h).start();
    made[0]!.onresult?.(said("First part"));
    vi.advanceTimersByTime(2000);
    made[0]!.onend?.();
    made[1]!.onresult?.(said("second part"));
    vi.advanceTimersByTime(END_OF_SPEECH_MS);
    expect(h.finals).toEqual(["First part second part"]);
  });

  it("does not repeat final results that a browser sends again", () => {
    const h = handlers();
    new WebSpeechStt("en", h).start();
    made[0]!.onresult?.(said("one", "two"));
    made[0]!.onresult?.(said("one", "two", "three"));
    vi.advanceTimersByTime(END_OF_SPEECH_MS);
    expect(h.finals).toEqual(["one two three"]);
  });

  it("reports the words heard before the recogniser gives up, then hands over", () => {
    const server = spyServer();
    const h = handlers();
    const engine = new AdaptiveStt((onUnusable) => new WebSpeechStt("en", h, { onUnusable }), server.make);
    engine.start();
    made[0]!.onresult?.(said("hello there"));
    made[0]!.onerror?.({ error: "network" });
    expect(h.finals).toEqual(["hello there"]);
    expect(engine.kind).toBe("server");
  });
});
