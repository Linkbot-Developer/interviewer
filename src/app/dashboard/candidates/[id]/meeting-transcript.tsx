import type { ReactNode } from "react";
import { TranscriptImport } from "@/components/meetings";
import { ImportSteps } from "@/components/review/import-steps";
import { Sheet } from "@/components/ui/sheet";
import type { Candidate } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";

type Props = {
  candidateId: string;
  candidate: Pick<Candidate, "consentAt" | "consentDeclinedAt" | "noticeVersion" | "meetingRef" | "transcriptRef" | "transcriptImportedAt" | "transcriptSource" | "decision">;
  provider: NonNullable<Candidate["meetingProvider"]>;
  meetingEnabled: boolean;
  linkForm: ReactNode;
};

function importStepLabel(candidate: Props["candidate"], meetingEnabled: boolean): string {
  if (candidate.transcriptImportedAt) return "Imported";
  if (candidate.consentDeclinedAt) return "Not possible (declined)";
  if (!candidate.consentAt) return "After agreement";
  if (!meetingEnabled) return "Switched off";
  if (candidate.decision) return "Not possible now (a decision is recorded, no transcript)";
  return "To do";
}

/** The two steps of a human-led interview: consent and the join link before the meeting, then the transcript import. */
export function MeetingTranscript({ candidateId, candidate, provider, meetingEnabled, linkForm }: Props) {
  const canImport = meetingEnabled && candidate.consentAt && !candidate.consentDeclinedAt && !candidate.decision;
  return (
    <Sheet labelledBy="meeting">
      <h2 id="meeting" className="text-title3 mb-2">Meeting transcript</h2>
      <ImportSteps
        steps={[
          {
            title: "Before the meeting",
            state: candidate.consentDeclinedAt ? "blocked" : candidate.consentAt && candidate.meetingRef ? "done" : "current",
            stateLabel: candidate.consentDeclinedAt ? "Declined" : !candidate.consentAt ? "Waiting for candidate" : candidate.meetingRef ? "Ready" : "Add the join link",
            children: (
              <div className="space-y-4">
                <p className="text-body text-ink-2">
                  {candidate.consentDeclinedAt
                    ? `The candidate declined transcript processing on ${formatDate(candidate.consentDeclinedAt)}. Nothing can be imported. Assess the interview without an AI assessment.`
                    : candidate.consentAt
                      ? `The candidate agreed to transcript processing on ${formatDate(candidate.consentAt)} (notice ${candidate.noticeVersion}).`
                      : "The candidate has not agreed yet. They are asked on their interview link before the meeting. Nothing can be imported until they agree."}
                </p>
                {linkForm}
              </div>
            ),
          },
          {
            title: "Get the transcript",
            state: candidate.transcriptImportedAt ? "done" : candidate.consentDeclinedAt || !candidate.consentAt || !meetingEnabled || candidate.decision ? "blocked" : "current",
            stateLabel: importStepLabel(candidate, meetingEnabled),
            children: canImport ? (
              <>
                {candidate.transcriptImportedAt && (
                  <p className="text-body mb-3 text-ink-2">Transcript imported {formatDate(candidate.transcriptImportedAt)} ({candidate.transcriptSource === "file" ? "uploaded file" : MEETING_LABELS[provider]}). Importing again replaces the transcript and the assessment.</p>
                )}
                <TranscriptImport candidateId={candidateId} platformLabel={MEETING_LABELS[provider]} platformConnected={TRANSCRIPT_SOURCES[provider].missing().length === 0} hasRef={Boolean(candidate.transcriptRef || candidate.meetingRef)} />
              </>
            ) : (
              <p className="text-body text-ink-2">
                {!meetingEnabled
                  ? `Transcript import for ${MEETING_LABELS[provider]} is switched off in Settings.`
                  : candidate.consentDeclinedAt || !candidate.consentAt
                    ? "Nothing can be imported until the candidate agrees."
                    : "A decision has been recorded, so a transcript can no longer be imported or replaced."}
              </p>
            ),
          },
        ]}
      />
    </Sheet>
  );
}
