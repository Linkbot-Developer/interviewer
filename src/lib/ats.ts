// ATS integration is out of scope. This typed stub marks where it would plug in.

export type CandidateExport = {
  candidateId: string;
  jobId: string;
  name: string;
  email: string;
  decision: "shortlist" | "hold" | "reject" | null;
  decidedBy: string | null;
  /** The AI weighted score. Null when the review rule hides it (always in Rate first); never fill it from the report directly. */
  weightedScore: number | null;
  competencyScores: { competencyId: string; name: string; score: number | null }[];
  note: string | null;
};

export type ExportResult = { ok: true; externalId: string } | { ok: false; reason: "not_configured" };

/** Push a reviewed candidate to an applicant tracking system. Not implemented. */
export async function exportCandidate(_payload: CandidateExport): Promise<ExportResult> {
  return { ok: false, reason: "not_configured" };
}
