// Import of the transcript of an interview a human recruiter ran on a meeting
// platform. Only text is fetched: never audio, video or recording files.
// A candidate's transcript is fetched only after the candidate consented on our
// page (see COMPLIANCE.md); callers enforce that, not the sources.

export type MeetingProvider = "lark" | "microsoft" | "google" | "zoom";

export interface TranscriptSegment {
  /** Display name the platform gave the speaker ("Speaker 1" when unknown). */
  speaker: string;
  /** Offset from the start of the meeting. */
  startMs: number;
  endMs?: number;
  text: string;
}

/** One meeting's transcript, and when that meeting session started, so the recruiter can check it is the right one. */
export interface TranscriptResult {
  segments: TranscriptSegment[];
  /** Start of the meeting session the transcript belongs to; null when the platform does not say. */
  startedAt: Date | null;
  /** Short recruiter-facing note, e.g. "2 transcripts in this meeting; imported the one nearest the planned time." No names or text. */
  note?: string;
}

export interface TranscriptSource {
  provider: MeetingProvider;
  /** e.g. "Lark Meetings (Minutes)". */
  label: string;
  /** What the recruiter pastes, shown as the field hint, e.g. "Minutes link or meeting ID". */
  refHint: string;
  /** Names of required environment variables that are not set. Never values. */
  missing(): string[];
  /**
   * Fetches the transcript of one meeting, oldest segment first.
   * `ref` is what the recruiter pasted; `organizerEmail` is the recruiter account that owns the meeting.
   * `near` is the planned interview time, when known: if the ref matches several sessions (recurring
   * rooms, standing codes, restarted transcription), pick the session that started closest to it;
   * without `near`, the newest. Always report the chosen session's start in `startedAt`.
   * Throws TranscriptError; "not_ready" when the platform is still producing it.
   */
  fetch(ref: string, opts: { organizerEmail: string; near?: Date | null }): Promise<TranscriptResult>;
}

export type TranscriptErrorKind = "not_configured" | "bad_ref" | "not_found" | "not_ready" | "forbidden" | "failed";

/** `message` is safe to show a recruiter and to log: no tokens, secrets or transcript text. */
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
