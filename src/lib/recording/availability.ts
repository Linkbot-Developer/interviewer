import type { Candidate } from "@/lib/db/schema";
import { capabilities, sessionSecretOk } from "@/lib/env";
import { ffmpegPath } from "./ffmpeg";
import { storeKind, type StoreKind } from "./store-kind";

/** Bump with any change to the recording notice text. */
const RECORDING_NOTICE_REV = 1;

/** The consent suffix of a recorded session's notice version, such as "#rec.1.r2". */
export const recordingNoticeSuffix = () => `#rec.${RECORDING_NOTICE_REV}.${storeKind() ?? "none"}`;

/** The processor line a recorded session's notice adds, or null when no third party stores the recording. */
export function recordingProcessor(): { name: string; receives: string; when: "always" | "voice" } | null {
  return storeKind() === "r2"
    ? { name: "Cloudflare R2 (storage of the interview recording)", receives: "the recording of your interview: your camera video, your voice and the interviewer's voice", when: "voice" }
    : null;
}

function recordingApprovedAt(): Date | null {
  const raw = process.env.RECORDING_APPROVED_AT?.trim();
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

type RecordingReadiness = {
  ready: boolean;
  approved: boolean;
  store: StoreKind | null;
  tts: boolean;
  ffmpeg: boolean;
  signing: boolean;
  missing: RecordingGap[];
};

export type RecordingGap = { reason: string; settings: string };

export function recordingReadiness(): RecordingReadiness {
  const approved = recordingApprovedAt() !== null;
  const store = storeKind();
  const tts = capabilities().serverTts;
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

/** Whether a session of this kind is recorded if the candidate joins now. */
export const sessionRecords = (kind: Candidate["kind"]): boolean => kind === "ai" && recordingReadiness().ready;
