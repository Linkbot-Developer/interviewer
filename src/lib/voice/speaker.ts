import type { AvatarProvider } from "@/lib/avatar/types";
import type { VoiceTap } from "@/lib/recording/recorder";

/** Splits streamed text into sentences so speech can start before the reply is complete. */
export function createSentenceSplitter(onSentence: (sentence: string) => void) {
  let buffer = "";
  const boundary = /([.!?。！？]+["')\]]?)(\s+)/;
  return {
    push(delta: string) {
      buffer += delta;
      for (let m = boundary.exec(buffer); m; m = boundary.exec(buffer)) {
        const end = m.index + m[1]!.length;
        const sentence = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + m[2]!.length);
        if (sentence) onSentence(sentence);
      }
    },
    flush() {
      const rest = buffer.trim();
      buffer = "";
      if (rest) onSentence(rest);
    },
  };
}

const TTS_TIMEOUT_MS = 12_000;

/** What the turn stream signed for one sentence: {"t":"s","q","n","sig"}. /api/tts speaks nothing without it. */
export type SentenceAuth = { seq: number; n: number; sig: string };

async function fetchSpeech(text: string, auth: SentenceAuth): Promise<ArrayBuffer | undefined> {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, seq: auth.seq, n: auth.n, sig: auth.sig }),
    signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
  });
  return res.ok ? res.arrayBuffer() : undefined;
}

/** A recorded interview needs every sentence's audio: a failed request is tried again, briefly. */
async function fetchWithRetry(text: string, auth: SentenceAuth, tries: number): Promise<ArrayBuffer | undefined> {
  for (let i = 0; i < tries; i++) {
    const data = await fetchSpeech(text, auth).catch(() => undefined);
    if (data) return data;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  return undefined;
}

/** Longest a sentence may take to speak before the queue moves on regardless. */
const speakLimitMs = (text: string) => 8_000 + text.length * 110;

/**
 * Plays sentences through the avatar in order. Speech for later sentences is
 * requested while earlier ones are still playing.
 */
export class SpeechQueue {
  private chain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(
    private opts: {
      avatar: () => AvatarProvider | null;
      serverTts: boolean;
      lang: string;
      soundOn: () => boolean;
      /** Called when a sentence starts being spoken. */
      onSentenceStart?: (text: string) => void;
      /**
       * The interview is recorded: every signed sentence's server speech is fetched (even with the sound off, and retried),
       * and the recording gets a copy as the sentence starts, or a note that it has none.
       */
      record?: () => VoiceTap | null;
    },
  ) {}

  /** Without `auth` (no signature from the server) the sentence is spoken by the browser's own voice, never fetched. */
  enqueue(text: string, auth?: SentenceAuth) {
    const generation = this.generation;
    const silent = !this.opts.soundOn();
    const recording = Boolean(this.opts.record?.());
    const audio = this.opts.serverTts && auth && (!silent || recording) ? fetchWithRetry(text, auth, recording ? 3 : 1) : Promise.resolve(undefined);
    this.chain = this.chain
      .then(async () => {
        if (generation !== this.generation) return;
        const data = await audio;
        if (generation !== this.generation) return;
        const tap = this.opts.record?.();
        if (tap && auth) {
          if (data) tap.play(data, { ...auth, text });
          else tap.missed({ ...auth, text });
        }
        this.opts.onSentenceStart?.(text);
        // A player that never reports the end of playback must not hold the interview.
        let guard: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          // With the sound off the audio was fetched only for the recording: the avatar stays silent, as before.
          this.opts.avatar()?.speak({ text, audio: silent ? undefined : data, lang: this.opts.lang, silent }),
          new Promise<void>((resolve) => (guard = setTimeout(resolve, speakLimitMs(text)))),
        ]).finally(() => clearTimeout(guard));
      })
      .catch(() => {});
  }

  /** Resolves when everything queued so far has been spoken. */
  drained(): Promise<void> {
    return this.chain;
  }

  cancel() {
    this.generation += 1;
    this.opts.avatar()?.interrupt();
    this.opts.record?.()?.interrupt();
  }
}
