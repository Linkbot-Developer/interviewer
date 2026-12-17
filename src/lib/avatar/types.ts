export type AvatarState = "idle" | "listening" | "thinking" | "speaking";

export type SpeakInput = {
  text: string;
  /** Encoded speech (mp3 or wav) from server TTS, when available. */
  audio?: ArrayBuffer;
  /** BCP 47 language tag. */
  lang: string;
  /** True when sound is off: animate without producing audio. */
  silent?: boolean;
};

/** A talking interviewer that owns both the picture and the playback of speech. */
export interface AvatarProvider {
  mount(container: HTMLElement): Promise<void>;
  setState(state: AvatarState): void;
  /** Speaks one sentence; resolves when it has finished or was interrupted. */
  speak(input: SpeakInput): Promise<void>;
  interrupt(): void;
  destroy(): void;
}

export type AvatarDeps = {
  audioContext: AudioContext | null;
};
