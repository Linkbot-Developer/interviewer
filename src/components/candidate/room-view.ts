import type { AvatarState } from "@/lib/avatar/types";

/** Where the conversation is. Each phase carries only its own words. */
export type Moment =
  | { phase: "connecting" }
  /** `voiced`: the sentences Anna has started to say. `text`: the reply received so far, `complete` once all of it has arrived. */
  | { phase: "speaking"; voiced: string; text: string; complete: boolean }
  /** `heard`: the candidate's words so far. `question`: the reply they are answering. */
  | { phase: "listening"; heard: string; question: string }
  | { phase: "thinking" }
  | { phase: "ended" };

export type Phase = Moment["phase"];

export const speakingMoment = (): Moment => ({ phase: "speaking", voiced: "", text: "", complete: false });

// Updates inside a phase. An update that arrives after its phase has ended is dropped.
export const withVoiced = (m: Moment, sentence: string): Moment =>
  m.phase !== "speaking" || m.voiced.endsWith(sentence) ? m : { ...m, voiced: m.voiced ? `${m.voiced} ${sentence}` : sentence };
export const withText = (m: Moment, text: string, complete = false): Moment => (m.phase === "speaking" ? { ...m, text, complete } : m);
export const withHeard = (m: Moment, heard: string): Moment => (m.phase === "listening" ? { ...m, heard } : m);

export const avatarState = (phase: Phase): AvatarState => (phase === "connecting" || phase === "ended" ? "idle" : phase);

export type StatusTone = "wait" | "anna" | "you" | "muted" | "blocked" | "ended";

export type RoomView = {
  status: { tone: StatusTone; text: string };
  asked: string | null;
  caption: { who: "anna" | "you"; text: string } | { who: "hint"; text: string } | { who: "none" };
  announce: string;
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

export function roomView(m: Moment, { muted, blocked, soundOn }: { muted: boolean; blocked: boolean; soundOn: boolean }): RoomView {
  const quiet = { asked: null, caption: { who: "none" } as const, announce: "", meter: false };
  switch (m.phase) {
    case "connecting":
      return { ...quiet, status: { tone: "wait", text: STATUS.connecting }, caption: { who: "hint", text: HINT.connecting } };
    case "speaking":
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
