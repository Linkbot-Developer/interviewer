import type { Page } from "@playwright/test";

/**
 * The candidate room is voice only. Test browsers get Chrome's fake camera and microphone (launch flags in the Playwright
 * config) but no speech service, so this stands in for the browser's SpeechRecognition. `say` hands the open recogniser one
 * final result; the room then sends it as a spoken answer after its end-of-speech pause, exactly as it does for real speech.
 * Install it before the room opens: `await context.addInitScript(fakeSpeechRecognition)`.
 */
export function fakeSpeechRecognition() {
  type Handler = ((event: unknown) => void) | null;
  const open = new Set<{ onresult: Handler; onerror: Handler }>();
  class FakeRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: Handler = null;
    onerror: Handler = null;
    onend: (() => void) | null = null;
    start() {
      open.add(this);
    }
    stop() {
      open.delete(this);
    }
    abort() {
      open.delete(this);
    }
  }
  const w = window as unknown as Record<string, unknown>;
  w.SpeechRecognition = FakeRecognition;
  w.webkitSpeechRecognition = FakeRecognition;
  // Each returns how many recognisers were open before it fired: a handler may stop its recogniser, as the room does on a fatal error.
  w.__say = (text: string) => {
    const listening = [...open];
    for (const rec of listening) rec.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: text } } } });
    return listening.length;
  };
  w.__failSpeech = (error: string) => {
    const listening = [...open];
    for (const rec of listening) rec.onerror?.({ error });
    return listening.length;
  };
}

/** Speaks `text` into the room's open recogniser. Throws when nothing is listening, so a test never waits for an answer that was not heard. */
export async function say(page: Page, text: string) {
  const heard = await page.evaluate((t) => (window as unknown as { __say: (t: string) => number }).__say(t), text);
  if (heard === 0) throw new Error("No speech recogniser is listening: it is not the candidate's turn, or the microphone is muted.");
}

/** Makes the open recogniser fail as a browser's does (`not-allowed`, `network`). Throws when nothing is listening. */
export async function failSpeech(page: Page, error: string) {
  const open = await page.evaluate((e) => (window as unknown as { __failSpeech: (e: string) => number }).__failSpeech(e), error);
  if (open === 0) throw new Error("No speech recogniser is listening.");
}
