import type { AvatarState } from "@/lib/avatar/types";

/**
 * Where the conversation is. Each phase carries only its own words, so entering a phase drops the words of the last one:
 * Anna's previous reply or the candidate's last answer cannot show while Anna is thinking.
 */
export type Moment =
  | { phase: "connecting" }
  /** `voiced`: the sentences Anna has started to say. `text`: the reply as received so far; `complete` once it has all arrived. */
  | { phase: "speaking"; voiced: string; text: string; complete: boolean }
  /** `heard`: the candidate's words so far. `question`: the reply they are answering. */
  | { phase: "listening"; heard: string; question: string }
  | { phase: "thinking" }
  | { phase: "ended" };

export type Phase = Moment["phase"];

export const speakingMoment = (): Moment => ({ phase: "speaking", voiced: "", text: "", complete: false });

// Updates inside a phase. An update that arrives after the phase has changed (a late caption, a late interim result) is dropped.
export const withVoiced = (m: Moment, sentence: string): Moment =>
  m.phase !== "speaking" || m.voiced.endsWith(sentence) ? m : { ...m, voiced: m.voiced ? `${m.voiced} ${sentence}` : sentence };
export const withText = (m: Moment, text: string, complete = false): Moment => (m.phase === "speaking" ? { ...m, text, complete } : m);
export const withHeard = (m: Moment, heard: string): Moment => (m.phase === "listening" ? { ...m, heard } : m);

/** The avatar follows the same phases; before the first reply and after the end it rests. */
export const avatarState = (phase: Phase): AvatarState => (phase === "connecting" || phase === "ended" ? "idle" : phase);

export type StatusTone = "wait" | "anna" | "you" | "muted" | "blocked" | "ended";

export type RoomView = {
  /** Whose turn it is, as a word. The room's one status line. */
  status: { tone: StatusTone; text: string };
  /** Anna's question, kept above the answer. Only with the sound off: captions are then the only way to get it. */
  asked: string | null;
  caption: { who: "anna" | "you"; text: string } | { who: "hint"; text: string } | { who: "none" };
  /** The complete reply, for screen readers. It is announced when it changes, so it is never a partial reply. */
  announce: string;
  /** The live microphone level shows: it is the candidate's turn and Anna can hear them. */
  meter: boolean;
};

export const STATUS = {
  connecting: "Connecting…",
  speaking: "Anna is speaking",
  listening: "Your turn. Anna is listening.",
  muted: "You are muted",
  blocked: "Anna cannot hear you.",
  thinking: "Anna is thinking…",
  ended: "The interview has ended.",
} as const;

export const HINT = {
  connecting: "Anna joins in a moment.",
  listening: "Speak your answer. Your words appear here.",
  muted: "Press Mute again to answer. Anna hears nothing while you are muted.",
} as const;

/** Everything the room shows about the conversation, derived from the moment and the candidate's settings. */
export function roomView(m: Moment, { muted, blocked, soundOn }: { muted: boolean; blocked: boolean; soundOn: boolean }): RoomView {
  const quiet = { asked: null, caption: { who: "none" } as const, announce: "", meter: false };
  switch (m.phase) {
    case "connecting":
      return { ...quiet, status: { tone: "wait", text: STATUS.connecting }, caption: { who: "hint", text: HINT.connecting } };
    case "speaking":
      // With the sound on the caption follows the voice; with it off there is no voice to follow, so it is the text as it arrives.
      return { ...quiet, status: { tone: "anna", text: STATUS.speaking }, caption: { who: "anna", text: soundOn ? m.voiced : m.text }, announce: m.complete ? m.text : "" };
    case "listening": {
      const base = { asked: soundOn ? null : m.question || null, announce: m.question };
      if (blocked) return { ...base, status: { tone: "blocked", text: STATUS.blocked }, caption: { who: "none" }, meter: false };
      if (muted) return { ...base, status: { tone: "muted", text: STATUS.muted }, caption: { who: "hint", text: HINT.muted }, meter: false };
      return { ...base, status: { tone: "you", text: STATUS.listening }, caption: m.heard ? { who: "you", text: m.heard } : { who: "hint", text: HINT.listening }, meter: true };
    }
    case "thinking":
      return { ...quiet, status: { tone: "wait", text: STATUS.thinking } };
    case "ended":
      return { ...quiet, status: { tone: "ended", text: STATUS.ended } };
  }
}
