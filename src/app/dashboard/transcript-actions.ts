"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates, type Candidate } from "@/lib/db/schema";
import { organizerEmail } from "@/lib/meetings/calendar";
import { importBlocked, importTranscript } from "@/lib/meetings/import";
import { TranscriptError, type MeetingProvider, type TranscriptSegment } from "@/lib/meetings/transcript-types";
import { MEETING_PROVIDERS, TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";
import { parseTranscriptFile, speakersOf } from "@/lib/meetings/transcripts/parse";
import { logError } from "@/lib/log";
import { loadSettings } from "@/lib/settings";
import { noticeVersionFor } from "@/lib/stages/notice";
import { importStageBlock } from "@/lib/stages/links";

export type TranscriptPick = { source: "platform" } | { source: "file"; fileName: string; content: string };
export type TranscriptPreview =
  | { ok: true; speakers: { speaker: string; segments: number; words: number; sample: string }[]; startedAt: string | null; note: string | null; mismatch: string | null }
  | { ok: false; error: string };

type LoadedTranscript = { ok: true; segments: TranscriptSegment[]; startedAt: Date | null; note: string | null; source: MeetingProvider | "file"; candidate: Candidate; enabled: MeetingProvider[] };

const MAX_FILE_CHARS = 500_000;
const MISMATCH_MS = 3 * 60 * 60 * 1000;

/** Parses an uploaded transcript file, or fetches the transcript from the candidate's meeting platform. */
async function loadSegments(candidateId: string, pick: TranscriptPick): Promise<LoadedTranscript | { ok: false; error: string }> {
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate) return { ok: false, error: "Candidate not found." };
  const cfg = await loadSettings(db, "transcriptProviders");
  const enabled = (cfg?.transcriptProviders ?? []).filter((p): p is MeetingProvider => MEETING_PROVIDERS.includes(p));
  const blocked = importBlocked(candidate, enabled, await noticeVersionFor(db, candidate)) ?? (await importStageBlock(db, candidate));
  if (blocked) return { ok: false, error: blocked };
  try {
    if (pick.source === "file") {
      if (typeof pick.content !== "string" || pick.content.length > MAX_FILE_CHARS) return { ok: false, error: "The file is too large. Transcripts are text files under 500 KB." };
      return { ok: true, segments: parseTranscriptFile(String(pick.fileName ?? "transcript.txt").slice(0, 200), pick.content), startedAt: null, note: null, source: "file", candidate, enabled };
    }
    const provider = candidate.meetingProvider!;
    const sourceImpl = TRANSCRIPT_SOURCES[provider];
    const missing = sourceImpl.missing();
    if (missing.length) return { ok: false, error: `${sourceImpl.label} is not connected (missing ${missing.join(", ")}). Upload the transcript file instead.` };
    const ref = candidate.transcriptRef || candidate.meetingRef;
    if (!ref) return { ok: false, error: `Add the join link or the transcript source first (${sourceImpl.refHint}).` };
    const got = await sourceImpl.fetch(ref, { organizerEmail: organizerEmail(), near: candidate.meetingAt });
    return { ok: true, segments: got.segments, startedAt: got.startedAt, note: got.note ?? null, source: provider, candidate, enabled };
  } catch (error) {
    if (error instanceof TranscriptError) return { ok: false, error: error.message };
    logError("transcript.fetch", error);
    return { ok: false, error: "The transcript could not be fetched. Try again, or upload the transcript file." };
  }
}

/** Lists the transcript's speakers so the recruiter can pick the candidate. Stores nothing. */
export async function previewTranscript(candidateId: string, pick: TranscriptPick): Promise<TranscriptPreview> {
  await requireRecruiter();
  const loaded = await loadSegments(candidateId, pick);
  if (!loaded.ok) return loaded;
  if (loaded.segments.length === 0) return { ok: false, error: "The transcript is empty." };
  const planned = loaded.candidate.meetingAt;
  const mismatch =
    planned && loaded.startedAt && Math.abs(planned.getTime() - loaded.startedAt.getTime()) > MISMATCH_MS
      ? "This transcript is from a meeting at a different time than the one planned for this candidate. It may be another interview in the same room or meeting link: check before importing."
      : null;
  return { ok: true, speakers: speakersOf(loaded.segments), startedAt: loaded.startedAt?.toISOString() ?? null, note: loaded.note, mismatch };
}

/** Imports the transcript with the chosen candidate speaker. */
export async function importTranscriptAction(candidateId: string, pick: TranscriptPick, candidateSpeaker: string): Promise<{ ok: boolean; message: string }> {
  const who = await requireRecruiter();
  const loaded = await loadSegments(candidateId, pick);
  const db = await getDb();
  if (!loaded.ok) {
    await audit(db, { actor: who.email, action: "transcript_import_failed", candidateId, detail: loaded.error.slice(0, 200) });
    return { ok: false, message: loaded.error };
  }
  const result = await importTranscript(db, { candidate: loaded.candidate, segments: loaded.segments, candidateSpeaker: String(candidateSpeaker).slice(0, 200), source: loaded.source, enabled: loaded.enabled, actor: who.email });
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath(`/dashboard/jobs/${loaded.candidate.jobId}`);
  return result.ok ? { ok: true, message: `Imported ${result.candidateTurns} answer(s) and ${result.interviewerTurns} interviewer turn(s). The scorecard is being drafted.` } : { ok: false, message: result.error };
}
