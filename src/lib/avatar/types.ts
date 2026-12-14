export type AvatarState = "idle" | "listening" | "thinking" | "speaking";

export type SpeakInput = {
  text: string;
  /** Encoded speech (mp3/wav) from server TTS, when available. */
  audio?: ArrayBuffer;
  /** BCP 47 language tag, used by browser speech synthesis. */
  lang: string;
  /** True when sound is off: animate without producing audio. */
  silent?: boolean;
};

/**
 * A talking interviewer. Implementations own both the picture and the playback
 * of speech, so lip movement and sound stay together.
 */
export interface AvatarProvider {
  readonly kind: "local" | "hosted";
  mount(container: HTMLElement): Promise<void>;
  setState(state: AvatarState): void;
  /** Speaks one sentence; resolves when it has finished (or was interrupted). */
  speak(input: SpeakInput): Promise<void>;
  interrupt(): void;
  destroy(): void;
}

export type AvatarDeps = {
  audioContext: AudioContext | null;
};
