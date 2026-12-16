// Shared by the candidate's browser and the server: no Node or React imports.
// The numbers come from the recording spike (docs/design/recording-plan.md, section 1).

/** A new piece is started this often, so a crash, reload or lost connection loses at most this much. */
export const PIECE_MS = 120_000;
/** MediaRecorder timeslice. Safari produces empty blobs below about 100 ms; 1 s is safe everywhere. */
export const TIMESLICE_MS = 1_000;
/** About 300 MB an hour at these rates. Safari's own default is near 10 Mbps, so it is always set. */
export const VIDEO_BPS = 600_000;
export const AUDIO_BPS_AAC = 96_000;
export const AUDIO_BPS_OPUS = 64_000;
/** A two-minute piece is about 10 MB; this leaves room for a browser that ignores the bitrate (Chrome on Android). */
export const MAX_PIECE_BYTES = 40 * 1024 * 1024;
/** More pieces than a three-hour interview with many rejoins needs. */
export const MAX_PIECES = 150;
/** Uploads are still taken this long after the interview ends, for the last piece. */
export const END_GRACE_MS = 10 * 60 * 1000;
/** How long the closing screen waits for the last upload before letting the candidate go. */
export const FINAL_UPLOAD_WAIT_MS = 20_000;
/** A piece the server could not process is retried this many times, then shown as missing. */
export const MAX_PROCESS_ATTEMPTS = 5;
/** One process's hold on a piece it is working on. Longer than any run can take (the processing route stops at 120 s). */
export const CLAIM_LEASE_MS = 5 * 60 * 1000;

/** First match wins. H.264/AAC MP4 plays everywhere; Firefox records only WebM, which the server converts. AV1 is avoided (CPU). */
export const VIDEO_TYPES = [
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4;codecs=avc1,opus",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
] as const;
export const AUDIO_TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"] as const;

/** The content types an upload may declare: the MIME type without its codec parameters. */
export const UPLOAD_TYPES = ["video/mp4", "video/webm", "audio/mp4", "audio/webm"] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];

/** "video/webm;codecs=vp8,opus" -> "video/webm". */
export const baseType = (mime: string): string => mime.split(";")[0]!.trim().toLowerCase();

export const isUploadType = (value: string): value is UploadType => (UPLOAD_TYPES as readonly string[]).includes(value);

/** The first type the browser can record, video or sound only. Null: this browser cannot record at all. */
export function pickRecordingType(isSupported: (type: string) => boolean, withVideo: boolean): string | null {
  const list: readonly string[] = withVideo ? VIDEO_TYPES : AUDIO_TYPES;
  for (const type of list) {
    try {
      if (isSupported(type)) return type;
    } catch {
      // Some browsers throw on a type they do not know rather than returning false.
    }
  }
  return null;
}

export const audioBitsFor = (mime: string) => (/opus|webm/.test(mime) ? AUDIO_BPS_OPUS : AUDIO_BPS_AAC);
