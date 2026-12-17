import { getTableColumns, sql } from "drizzle-orm";
import { generateToken, hashToken } from "./invite";
import * as schema from "./db/schema";
import type { Candidate } from "./db/schema";

type Treatment =
  | { treatment: "kept"; reason: string }
  /** Reset to the column's default, or null when it has none. */
  | { treatment: "cleared" }
  | { treatment: "replaced"; value: () => unknown };

export const CANDIDATE_COLUMNS: Record<keyof Candidate, Treatment> = {
  id: { treatment: "kept", reason: "The tombstone's key; calendar_events and the job's candidate list refer to it. A random id says nothing about the person." },
  jobId: { treatment: "kept", reason: "Keeps the job's candidate count coherent." },
  name: { treatment: "replaced", value: () => "Deleted candidate" },
  email: { treatment: "replaced", value: () => "deleted@invalid" },
  tokenHash: { treatment: "replaced", value: () => hashToken(generateToken()) },
  tokenExpiresAt: { treatment: "kept", reason: "Link expiry shown in the job's candidate list; a timestamp derived from the invite date, not about the person." },
  tokenConsumedAt: { treatment: "cleared" },
  sessionHash: { treatment: "cleared" },
  status: { treatment: "kept", reason: "The job's candidate list and funnel counts read it; it says how far the link got, not what the person said." },
  consentAt: { treatment: "cleared" },
  mode: { treatment: "cleared" },
  startedAt: { treatment: "cleared" },
  lastSeenAt: { treatment: "cleared" },
  pausedMs: { treatment: "cleared" },
  completedAt: { treatment: "cleared" },
  endedReason: { treatment: "cleared" },
  state: { treatment: "cleared" },
  decision: { treatment: "kept", reason: "Decision record: a human decision existed. How long it is kept is a counsel/owner decision (p1-privacy decision 4); erasure never writes decision fields." },
  decisionAt: { treatment: "kept", reason: "Part of the decision record; see decision." },
  decisionBy: { treatment: "kept", reason: "Part of the decision record: which recruiter decided; see decision." },
  note: { treatment: "cleared" },
  reviewerScores: { treatment: "cleared" },
  purgeAfter: { treatment: "cleared" },
  deletedAt: { treatment: "replaced", value: () => new Date() },
  createdAt: { treatment: "kept", reason: "When the invite was created; the job's candidate list is ordered by it." },
  turnStartedAt: { treatment: "cleared" },
  ttsChars: { treatment: "cleared" },
  sttCalls: { treatment: "cleared" },
  avatarSessions: { treatment: "cleared" },
  reportStatus: { treatment: "cleared" },
  reportError: { treatment: "cleared" },
  reportAttempts: { treatment: "cleared" },
  reportRequestedAt: { treatment: "cleared" },
  reopenedCount: { treatment: "cleared" },
  timeFactor: { treatment: "cleared" },
  allowText: { treatment: "cleared" },
  adjustmentRequestedAt: { treatment: "cleared" },
  noticeVersion: { treatment: "cleared" },
  kind: { treatment: "kept", reason: "AI or meeting interview: the job's candidate list shows it, and it describes the invite, not the person." },
  meetingProvider: { treatment: "kept", reason: "Which meeting platform the invite named; configuration, not about the person." },
  meetingRef: { treatment: "cleared" },
  transcriptRef: { treatment: "cleared" },
  meetingAt: { treatment: "cleared" },
  scheduledAt: { treatment: "cleared" },
  timing: { treatment: "cleared" }, // back to the default, "anytime"
  pickWindows: { treatment: "cleared" },
  consentDeclinedAt: { treatment: "cleared" },
  consentWithdrawnAt: { treatment: "cleared" },
  transcriptImportedAt: { treatment: "cleared" },
  transcriptSource: { treatment: "cleared" },
  secondRating: { treatment: "cleared" },
  secondRatingDraw: { treatment: "cleared" },
  applicationId: { treatment: "kept", reason: "Tombstone structure: groups the sessions of one application. A random id with no personal content." },
  stageIndex: { treatment: "kept", reason: "Position of the session in the plan; structure, not about the person." },
  stageId: { treatment: "kept", reason: "Which planned stage the session was; configuration, not about the person." },
  openAt: { treatment: "cleared" },
  closeAt: { treatment: "cleared" },
  cancelledAt: { treatment: "kept", reason: "A recruiter's cancel time, part of the decision record. It must stay: the partial unique index on (application_id, stage_index) is defined on 'cancelled_at IS NULL', so clearing it on two rows of one index would make erasure fail." },
  missedAt: { treatment: "cleared" },
  unlockedAt: { treatment: "cleared" },
  linkIssuedAt: { treatment: "cleared" },
  unlockedBy: { treatment: "kept", reason: "Staff email that unlocked the stage: part of the decision record, like decisionBy." },
  recording: { treatment: "cleared" },
};

type ApplicationRow = typeof schema.applications.$inferSelect;

export const APPLICATION_COLUMNS: Record<keyof ApplicationRow, Treatment> = {
  id: { treatment: "kept", reason: "The tombstone's key; sessions refer to it. A random id." },
  jobId: { treatment: "kept", reason: "Keeps the job's application count coherent." },
  mode: { treatment: "kept", reason: "Job configuration copied at invite, not about the person." },
  stages: { treatment: "cleared" },
  status: { treatment: "kept", reason: "Counts and funnel read it; it follows the kept decision record." },
  closedAt: { treatment: "cleared" },
  purgeAfter: { treatment: "cleared" },
  createdAt: { treatment: "kept", reason: "When the application was created; ordering and the retention cap." },
  deletedAt: { treatment: "replaced", value: () => new Date() },
  idempotencyKey: { treatment: "cleared" },
};

type RelatedTreatment = { treatment: "deleted" } | { treatment: "pseudonymised" } | { treatment: "kept"; reason: string };

/** Names of exported tables that have a `candidateId` column. */
type TablesRefCandidate = { [K in keyof typeof schema]: (typeof schema)[K] extends { candidateId: unknown } ? K : never }[keyof typeof schema];

export const RELATED_TABLES: Record<TablesRefCandidate, RelatedTreatment> = {
  turns: { treatment: "deleted" },
  integrityEvents: { treatment: "deleted" },
  reports: { treatment: "deleted" },
  ratings: { treatment: "deleted" },
  aiViews: { treatment: "deleted" },
  recordingPieces: { treatment: "deleted" },
  auditLog: { treatment: "pseudonymised" },
  calendarEvents: { treatment: "kept", reason: "Event ids only, no name, email or link; the maintenance job needs them to finish withdrawing an invitation the provider could not cancel at once." },
};

/** The values a tombstone row is overwritten with: defaults for cleared columns, fresh values for replaced ones. */
function tombstoneFrom(ledger: Record<string, Treatment>, columns: Record<string, { hasDefault: boolean; default: unknown }>, label: string): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(ledger)) {
    if (c.treatment === "kept") continue;
    if (c.treatment === "replaced") {
      values[name] = c.value();
      continue;
    }
    const column = columns[name]!;
    if (column.hasDefault && column.default === undefined) throw new Error(`${label}.${name} has a computed default; give it an explicit tombstone value`);
    values[name] = column.hasDefault ? column.default : null;
  }
  return values;
}

/** `perRow` makes tokenHash a per-row SQL expression, for one UPDATE that tombstones several rows. */
export const candidateTombstone = (opts: { perRow?: boolean } = {}): Partial<Candidate> => {
  const values = tombstoneFrom(CANDIDATE_COLUMNS, getTableColumns(schema.candidates) as never, "candidates");
  if (opts.perRow) values.tokenHash = sql`lower(hex(randomblob(32)))`;
  return values as Partial<Candidate>;
};

export const applicationTombstone = (): Partial<ApplicationRow> => tombstoneFrom(APPLICATION_COLUMNS, getTableColumns(schema.applications) as never, "applications") as Partial<ApplicationRow>;
