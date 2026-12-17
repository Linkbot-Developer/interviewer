import type { Candidate } from "@/lib/db/schema";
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
 * Legal sign-off. COMPLIANCE.md forbids storing video without legal review and an updated notice; nothing is recorded
 * until RECORDING_APPROVED_AT holds the date of that sign-off.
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
  /** Why interviews are not being recorded: a plain reason for every recruiter, and the settings an administrator fixes. Empty when ready. */
  missing: RecordingGap[];
};

export type RecordingGap = { reason: string; settings: string };

export function recordingReadiness(): RecordingReadiness {
  const approved = recordingApprovedAt() !== null;
  const store = storeKind();
  const tts = capabilities().serverTts;
  // Asked from functions that do not carry the binary (pages, the notice, Join): the build says whether the processing
  // routes ship it. FFMPEG_PATH (Docker) or a binary found here counts too.
  const ff = process.env.FFMPEG_SHIPPED === "1" || ffmpegPath() !== null;
  const signing = sessionSecretOk();
  const missing: RecordingGap[] = [];
  if (!approved) missing.push({ reason: "legal sign-off is not recorded", settings: "RECORDING_APPROVED_AT" });
  if (!store) missing.push({ reason: "no recording storage is connected", settings: "a private Cloudflare R2 bucket: R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY; or RECORDING_STORE=disk" });
  if (!tts) missing.push({ reason: "no speech service is connected, so the interviewer's voice could not be recorded", settings: "ELEVENLABS_API_KEY or an AI Gateway key" });
  if (!ff) missing.push({ reason: "ffmpeg is not available on the server", settings: "FFMPEG_PATH, or the ffmpeg-static package in the build" });
  if (!signing) missing.push({ reason: "the session secret is not set", settings: "SESSION_SECRET, at least 32 characters" });
  return { ready: missing.length === 0, approved, store, tts, ffmpeg: ff, signing, missing };
}

/**
 * Whether this session is recorded if the candidate joins now: every AI interview is, whenever the server is ready. There is
 * no per-job choice. The invite page, the notice version and Join all ask this, so the three always agree.
 */
export const sessionRecords = (kind: Candidate["kind"]): boolean => kind === "ai" && recordingReadiness().ready;
