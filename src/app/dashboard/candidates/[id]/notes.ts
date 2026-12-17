import type { Candidate } from "@/lib/db/schema";

const ENDED = {
  completed: "The interview ran to its end.",
  candidate_ended: "The candidate ended the interview early.",
  connection_lost: "The connection was lost for more than 2 minutes, so the interview was closed. This is a technical event, not a judgement of the candidate. You can reopen the interview so they can continue.",
  time_limit: "The interview ran well past its planned length and was closed automatically.",
  transcript_imported: "A person ran this interview on a meeting platform. The transcript was imported with the candidate's agreement; the assessment reads only the chosen candidate speaker's words.",
} as const;

export const endedText = (reason: string) => ENDED[reason as keyof typeof ENDED];

export type PageNote = { key: string; tier: "info" | "attention" | "problem"; title?: string; role?: "status" | "alert"; body: string };

type NoteFacts = {
  candidate: Pick<Candidate, "status" | "reopenedCount" | "endedReason">;
  blind: boolean;
  fallbackTurns: number;
  interviewerTurns: number;
  modelOn: boolean;
  missingRecording: { unrecorded: boolean } | null;
  missed: boolean;
};

/** The review page's notes, most important first. */
export function pageNotes({ candidate, blind, fallbackTurns, interviewerTurns, modelOn, missingRecording, missed }: NoteFacts): PageNote[] {
  const completed = candidate.status === "completed";
  const notes: PageNote[] = [];
  if (blind) notes.push({ key: "blind", tier: "info", title: "Second rating.", body: "You are giving an independent second rating. You do not see the first rating, the decision, the note, the AI's assessment or the AI's quotes. Read the transcript below and rate from what the candidate said." });
  if (candidate.status === "started") notes.push({ key: "started", tier: "info", role: "status", body: "This interview is still in progress. You can score it after it finishes." });
  if (candidate.status === "invited" && candidate.reopenedCount > 0)
    notes.push({ key: "reopened", tier: "info", body: "This interview was reopened. The candidate can continue from where they stopped with the new link; you can score it again when they finish." });
  if (completed && candidate.endedReason && candidate.endedReason !== "completed") notes.push({ key: "ended", tier: "info", body: endedText(candidate.endedReason) });
  if (completed && fallbackTurns > 0 && modelOn)
    notes.push({
      key: "fallback",
      tier: "attention",
      body: `The AI model was unavailable for ${fallbackTurns} of ${interviewerTurns} interviewer turns, so scripted questions were asked instead. Those turns did not adapt to the candidate's answers. Take that into account, or reopen the interview.`,
    });
  if (missingRecording)
    notes.push({
      key: "unrecorded",
      tier: "attention",
      body: missingRecording.unrecorded
        ? "The candidate's browser could not record this interview, so there is nothing to play. The transcript is complete."
        : "The candidate agreed to a recorded interview, but no part of the recording reached the server, so there is nothing to play. The transcript is complete.",
    });
  if (missed) notes.push({ key: "missed", tier: "attention", body: "The candidate did not open this stage's link before it closed. You can reschedule it from the pipeline." });
  return notes;
}
