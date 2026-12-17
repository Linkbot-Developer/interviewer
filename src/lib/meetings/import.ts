import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, reports, settings, turns, type Candidate } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { logError } from "@/lib/log";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import { noticeVersionFor } from "@/lib/stages/notice";
import { applicationActive, importStageBlock, isMultiStage, predecessorProceeded } from "@/lib/stages/links";
import { recomputeRetention } from "@/lib/retention";
import { DAY_MS } from "@/lib/time-units";
import { toTurns } from "./transcripts/parse";
import type { MeetingProvider, TranscriptSegment } from "./transcript-types";

/** Version of the meeting transcript notice the candidate agrees to. */
export const MEETING_NOTICE_VERSION = "meeting-2026-12-14.4";

export const MEETING_LABELS: Record<MeetingProvider, string> = { lark: "Lark Meetings", microsoft: "Microsoft Teams", google: "Google Meet", zoom: "Zoom" };

const TURNS_PER_INSERT = 500;

/** Why a transcript may not be imported for this candidate, or null when it may. */
export function importBlocked(c: Candidate, enabled: MeetingProvider[], expectedNoticeVersion: string = effectiveMeetingNoticeVersion()): string | null {
  if (c.deletedAt) return "This candidate's data was deleted.";
  if (c.kind !== "meeting" || !c.meetingProvider) return "This is not a meeting interview.";
  if (!enabled.includes(c.meetingProvider)) return `Transcript import for ${MEETING_LABELS[c.meetingProvider]} is switched off in Settings.`;
  if (c.consentDeclinedAt) return "The candidate declined transcript processing. Nothing can be imported.";
  if (!c.consentAt) return "The candidate has not agreed yet. They agree on their private link before the meeting.";
  if (c.noticeVersion !== expectedNoticeVersion) return "The notice changed since the candidate agreed. Ask them to open their private link and agree to the current wording.";
  if (c.decision) return "A decision is already recorded. Clear it before importing a new transcript.";
  return null;
}

type ImportOutcome = { ok: true; candidateTurns: number; interviewerTurns: number } | { ok: false; error: string };

/**
 * Replaces the candidate's transcript with an imported one and removes the old assessment.
 * The chosen speaker is the candidate; every other speaker is the interviewer.
 */
export async function importTranscript(
  db: Db,
  input: { candidate: Candidate; segments: TranscriptSegment[]; candidateSpeaker: string; source: MeetingProvider | "file"; enabled: MeetingProvider[]; actor: string; now?: Date },
): Promise<ImportOutcome> {
  const { candidate } = input;
  const blocked = importBlocked(candidate, input.enabled, await noticeVersionFor(db, candidate)) ?? (await importStageBlock(db, candidate));
  if (blocked) return { ok: false, error: blocked };
  const now = input.now ?? new Date();
  const multi = await isMultiStage(db, candidate);
  const rows = toTurns(input.segments, input.candidateSpeaker);
  const candidateTurns = rows.filter((r) => r.role === "candidate").length;
  const interviewerTurns = rows.length - candidateTurns;
  if (candidateTurns === 0) return { ok: false, error: "The chosen speaker says nothing in this transcript. Pick the candidate's name." };
  if (interviewerTurns === 0) return { ok: false, error: "Only one speaker was found. The transcript needs both the interviewer and the candidate." };

  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const retentionDays = cfg?.retentionDays ?? 30;
  const t0 = rows[0]!.tMs;
  const updated = await db
    .update(candidates)
    .set({
      status: "completed",
      startedAt: candidate.startedAt ?? now,
      completedAt: now,
      endedReason: "transcript_imported",
      transcriptImportedAt: now,
      transcriptSource: input.source,
      ...(multi ? {} : { purgeAfter: new Date(now.getTime() + retentionDays * DAY_MS) }),
      reportStatus: "none",
      reportError: null,
      reportAttempts: 0,
      reportRequestedAt: null,
    })
    .where(and(eq(candidates.id, candidate.id), isNull(candidates.deletedAt), isNull(candidates.cancelledAt), applicationActive, predecessorProceeded, isNull(candidates.consentDeclinedAt), isNotNull(candidates.consentAt), isNull(candidates.decision)))
    .returning({ id: candidates.id });
  if (updated.length === 0) return { ok: false, error: "The candidate's consent, decision or data changed meanwhile, or the stage is no longer open. Nothing was imported." };
  if (multi && candidate.applicationId) await recomputeRetention(db, candidate.applicationId, now).catch((error) => logError("retention.recompute", error));
  const clearTranscript = () => [db.delete(turns).where(eq(turns.candidateId, candidate.id)), db.delete(reports).where(eq(reports.candidateId, candidate.id))] as const;
  const values = rows.map((r, i) => ({ candidateId: candidate.id, seq: i + 1, role: r.role, roundId: "meeting", text: r.text, tMs: Math.max(0, r.tMs - t0), source: "voice" as const }));
  const inserts = Array.from({ length: Math.ceil(values.length / TURNS_PER_INSERT) }, (_, i) => db.insert(turns).values(values.slice(i * TURNS_PER_INSERT, (i + 1) * TURNS_PER_INSERT)));
  await db.batch([...clearTranscript(), ...inserts]);
  const [current] = await db.select({ deletedAt: candidates.deletedAt, declined: candidates.consentDeclinedAt }).from(candidates).where(eq(candidates.id, candidate.id));
  if (!current || current.deletedAt || current.declined) {
    await db.batch(clearTranscript());
    return { ok: false, error: "The candidate withdrew, or their data was deleted, during the import. Nothing was kept." };
  }
  await audit(db, { actor: input.actor, action: "transcript_imported", candidateId: candidate.id, jobId: candidate.jobId, detail: `${input.source}: ${candidateTurns} candidate turn(s), ${interviewerTurns} interviewer turn(s)` });
  return { ok: true, candidateTurns, interviewerTurns };
}
