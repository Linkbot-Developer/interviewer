import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { timestampMs } from "./columns";
import { candidates } from "./interviews";

/** One interviewer sentence that did not reach the recording's sound (browser speech, a failed fetch): filled in by the server. */
export type UnmixedSentence = { seq: number; n: number; sig: string; text: string; offsetMs: number };
/** The HLS lines ffmpeg wrote for one processed piece: its init section and its fragments, addressed by byte range. */
export type PiecePlaylist = { map: string; fragments: { duration: number; range: string }[] };

/** A recorded stretch of an interview, about two minutes, converted on its own into a seekable HLS fMP4 file. */
export const recordingPieces = sqliteTable(
  "recording_pieces",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    seq: integer("seq").notNull(),
    /** Where the browser's file was uploaded; cleared once the processed file exists. */
    rawPath: text("raw_path"),
    /** The processed, seekable file. Null until processed. */
    path: text("path"),
    mime: text("mime"),
    /** Server clock: `endedAt` is when the browser reported the piece finished; `startedAt` = endedAt − duration once processed. */
    startedAt: timestampMs("started_at"),
    endedAt: timestampMs("ended_at"),
    durationMs: integer("duration_ms"),
    bytes: integer("bytes"),
    hasVideo: integer("has_video", { mode: "boolean" }).notNull().default(true),
    playlist: text("playlist", { mode: "json" }).$type<PiecePlaylist>(),
    /** Sentences to fill in; emptied once mixed. `filled` keeps how many were recreated. */
    unmixed: text("unmixed", { mode: "json" }).$type<UnmixedSentence[]>(),
    filled: integer("filled").notNull().default(0),
    /**
     * open: upload on its way. uploaded: the file arrived. ready: processed. lost: never arrived. failed: could not be
     * processed. unrecorded: a marker with no file, from where the candidate's browser could not record.
     */
    state: text("state", { enum: ["open", "uploaded", "ready", "lost", "failed", "unrecorded"] }).notNull().default("open"),
    attempts: integer("attempts").notNull().default(0),
    /** When a process took this piece to work on it. Another may take it only once this is older than the claim lease. */
    claimedAt: timestampMs("claimed_at"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("recording_pieces_candidate_seq").on(t.candidateId, t.seq), index("recording_pieces_state").on(t.state)],
);

/** Stored files waiting to be deleted; the maintenance job retries until the delete succeeds. */
export const blobDeletions = sqliteTable(
  "blob_deletions",
  {
    path: text("path").primaryKey(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestampMs("next_at").notNull(),
  },
  (t) => [index("blob_deletions_next").on(t.nextAt)],
);

export type RecordingPiece = typeof recordingPieces.$inferSelect;
