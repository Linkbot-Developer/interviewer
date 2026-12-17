// Recording limits and media types, shared by the candidate's browser and the server.

export const PIECE_MS = 120_000;
export const TIMESLICE_MS = 1_000;
export const VIDEO_BPS = 600_000;
const AUDIO_BPS_AAC = 96_000;
const AUDIO_BPS_OPUS = 64_000;
export const MAX_PIECE_BYTES = 40 * 1024 * 1024;
export const MAX_PIECES = 150;
/** The most interviewer sentences one piece may ask the server to recreate. */
export const MAX_UNMIXED = 40;
/** How long after the interview ends uploads are still taken. */
export const END_GRACE_MS = 10 * 60 * 1000;
export const FINAL_UPLOAD_WAIT_MS = 20_000;
export const MAX_PROCESS_ATTEMPTS = 5;
/** How long one process holds a piece it is processing. */
export const CLAIM_LEASE_MS = 5 * 60 * 1000;

const VIDEO_TYPES = [
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4;codecs=avc1,opus",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
] as const;
const AUDIO_TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"] as const;

const UPLOAD_TYPES = ["video/mp4", "video/webm", "audio/mp4", "audio/webm"] as const;
type UploadType = (typeof UPLOAD_TYPES)[number];

export const baseType = (mime: string): string => mime.split(";")[0]!.trim().toLowerCase();

export const isUploadType = (value: string): value is UploadType => (UPLOAD_TYPES as readonly string[]).includes(value);

/** The first type the browser can record, with video or sound only. Null when it can record none. */
export function pickRecordingType(isSupported: (type: string) => boolean, withVideo: boolean): string | null {
  const list: readonly string[] = withVideo ? VIDEO_TYPES : AUDIO_TYPES;
  for (const type of list) {
    try {
      if (isSupported(type)) return type;
    } catch {}
  }
  return null;
}

export const audioBitsFor = (mime: string) => (/opus|webm/.test(mime) ? AUDIO_BPS_OPUS : AUDIO_BPS_AAC);
