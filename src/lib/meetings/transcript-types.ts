// Types for importing the text transcript of an interview a human recruiter ran on a meeting platform.

export type MeetingProvider = "lark" | "microsoft" | "google" | "zoom";

export interface TranscriptSegment {
  /** Display name the platform gave the speaker ("Speaker 1" when unknown). */
  speaker: string;
  /** Offset from the start of the meeting. */
  startMs: number;
  endMs?: number;
  text: string;
}

export interface TranscriptResult {
  segments: TranscriptSegment[];
  /** Start of the meeting session the transcript belongs to; null when the platform does not say. */
  startedAt: Date | null;
  /** Short recruiter-facing note about which session was chosen. No names or text. */
  note?: string;
}

export interface TranscriptSource {
  provider: MeetingProvider;
  label: string;
  /** What the recruiter pastes, shown as the field hint. */
  refHint: string;
  /** Names of required environment variables that are not set. */
  missing(): string[];
  /**
   * Fetches the transcript of one meeting, oldest segment first.
   * `ref` is what the recruiter pasted; `organizerEmail` is the recruiter account that owns the meeting.
   * When the ref matches several sessions, picks the one that started closest to `near`, else the newest,
   * and reports its start in `startedAt`. Throws TranscriptError; "not_ready" when the platform is still producing it.
   */
  fetch(ref: string, opts: { organizerEmail: string; near?: Date | null }): Promise<TranscriptResult>;
}

export type TranscriptErrorKind = "not_configured" | "bad_ref" | "not_found" | "not_ready" | "forbidden" | "failed";

/** An import failure whose `message` is safe to show a recruiter and to log. */
export class TranscriptError extends Error {
  constructor(
    message: string,
    readonly kind: TranscriptErrorKind,
    readonly provider?: MeetingProvider,
    readonly status?: number,
  ) {
    super(message);
    this.name = "TranscriptError";
  }
}
