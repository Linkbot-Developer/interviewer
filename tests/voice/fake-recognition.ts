// A fake webkitSpeechRecognition, and the handlers and engines the speech-to-text tests drive it with.
import { afterEach, beforeEach, vi } from "vitest";
import { AdaptiveStt, type SttEngine, type SttHandlers } from "@/lib/voice/stt";
import { WebSpeechStt } from "@/lib/voice/web-speech-stt";

type Fake = {
  started: number;
  aborted: number;
  onresult: ((e: unknown) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

/** Every recogniser the code under test has constructed, oldest first. */
export const made: Fake[] = [];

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

/** Installs the fake recogniser and fake timers around every test of the calling file. */
export function useFakeRecognition() {
  beforeEach(() => {
    made.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("window", { webkitSpeechRecognition: FakeRecognition });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

export const handlers = (): SttHandlers & { errors: string[]; finals: string[] } => {
  const errors: string[] = [];
  const finals: string[] = [];
  return { errors, finals, onInterim() {}, onFinal: (t) => void finals.push(t), onError: (m) => void errors.push(m) };
};

/** A result event whose list holds these transcripts in order: the last one interim, the others final. */
export const said = (...parts: string[]) => ({
  resultIndex: 0,
  results: Object.assign({ length: parts.length }, parts.map((transcript, i) => ({ isFinal: i < parts.length - 1, 0: { transcript } }))),
});

export function spyServer() {
  const calls = { started: 0 };
  const engine: SttEngine = { kind: "server", start: () => void (calls.started += 1), stop() {}, destroy() {} };
  return { calls, make: () => engine };
}

/** An AdaptiveStt over a browser recogniser reporting to `h`, falling back to `server` when there is one. */
export const adaptive = (h: SttHandlers, server: ReturnType<typeof spyServer> | null, level?: () => number) =>
  new AdaptiveStt((onUnusable) => new WebSpeechStt("en", h, { onUnusable, level }), server?.make ?? null);
