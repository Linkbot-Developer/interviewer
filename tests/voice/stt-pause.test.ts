// The pause after which browser speech recognition reports a spoken answer.
import { describe, expect, it, vi } from "vitest";
import { END_OF_SPEECH_MS, endOfSpeechMs } from "@/lib/voice/stt";
import { WebSpeechStt } from "@/lib/voice/web-speech-stt";
import { adaptive, handlers, made, said, spyServer, useFakeRecognition } from "./fake-recognition";

useFakeRecognition();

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
    const engine = adaptive(h, server);
    engine.start();
    made[0]!.onresult?.(said("hello there"));
    made[0]!.onerror?.({ error: "network" });
    expect(h.finals).toEqual(["hello there"]);
    expect(engine.kind).toBe("server");
  });
});
