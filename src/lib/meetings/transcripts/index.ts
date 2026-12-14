import type { MeetingProvider, TranscriptSource } from "../transcript-types";
import { googleTranscripts } from "./google";
import { larkTranscripts } from "./lark";
import { microsoftTranscripts } from "./microsoft";
import { zoomTranscripts } from "./zoom";

export const TRANSCRIPT_SOURCES: Record<MeetingProvider, TranscriptSource> = { lark: larkTranscripts, microsoft: microsoftTranscripts, google: googleTranscripts, zoom: zoomTranscripts };
export const MEETING_PROVIDERS: MeetingProvider[] = ["lark", "microsoft", "google", "zoom"];
