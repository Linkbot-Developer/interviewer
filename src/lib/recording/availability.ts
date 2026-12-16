import type { Job } from "@/lib/db/schema";
import { capabilities, sessionSecretOk } from "@/lib/env";
import { ffmpegPath } from "./ffmpeg";
import { storeKind, type StoreKind } from "./store";

/**
 * Revision of the recording notice text. A session that is recorded stores its consent under
 * `<notice version>#rec.<this>`, so a candidate who read the notice without the recording paragraph can never start a
 * recorded interview, and the other way round. Bump it, in the same release as the text, whenever that text changes.
 */
export const RECORDING_NOTICE_REV = 1;
/** "#rec.1.r2": the store is part of it, because it decides whether a third party holds the recording (see recordingProcessor). */
export const recordingNoticeSuffix = () => `#rec.${RECORDING_NOTICE_REV}.${storeKind() ?? "none"}`;

/** The processor line a recorded session's notice adds. Disk storage is the agency's own server: no third party to name. */
export function recordingProcessor(): { name: string; receives: string; when: "always" | "voice" } | null {
  return storeKind() === "r2"
    ? { name: "Cloudflare R2 (storage of the interview recording)", receives: "the recording of your interview: your camera video, your voice and the interviewer's voice", when: "voice" }
    : null;
}

/**
 * Legal sign-off. COMPLIANCE.md forbids storing video without legal review and an updated notice; the job setting cannot
 * be turned on, and nothing is recorded, until RECORDING_APPROVED_AT holds the date of that sign-off.
 */
export function recordingApprovedAt(): Date | null {
  const raw = process.env.RECORDING_APPROVED_AT?.trim();
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type RecordingReadiness = {
  ready: boolean;
  approved: boolean;
  store: StoreKind | null;
  /** Server speech: needed so every interviewer sentence is captured, and to recreate one the browser spoke itself. */
  tts: boolean;
  ffmpeg: boolean;
  /** Sentence signatures (SESSION_SECRET): a recreated sentence is only ever one this server streamed. */
  signing: boolean;
  /** Plain-language reasons the setting is unavailable, for the recruiter. */
  missing: string[];
};

export function recordingReadiness(): RecordingReadiness {
  const approved = recordingApprovedAt() !== null;
  const store = storeKind();
  const tts = capabilities().serverTts;
  // Asked from functions that do not carry the binary (pages, the notice, Join): the build says whether the processing
  // routes ship it. FFMPEG_PATH (Docker) or a binary found here counts too.
  const ff = process.env.FFMPEG_SHIPPED === "1" || ffmpegPath() !== null;
  const signing = sessionSecretOk();
  const missing: string[] = [];
  if (!approved) missing.push("legal sign-off is not recorded (RECORDING_APPROVED_AT)");
  if (!store) missing.push("no recording storage is connected (a private Cloudflare R2 bucket: R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY; or RECORDING_STORE=disk)");
  if (!tts) missing.push("server speech is not configured, so the interviewer's voice could not always be recorded");
  if (!ff) missing.push("ffmpeg is not available on the server");
  if (!signing) missing.push("SESSION_SECRET is not set");
  return { ready: missing.length === 0, approved, store, tts, ffmpeg: ff, signing, missing };
}

/** Whether an AI interview of this job is recorded if a candidate joins now. The page, the notice and Join all ask this. */
export const jobRecords = (job: Pick<Job, "recordSession"> | null | undefined): boolean => Boolean(job?.recordSession) && recordingReadiness().ready;
