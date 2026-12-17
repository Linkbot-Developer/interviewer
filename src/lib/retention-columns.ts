import { getTableColumns, sql } from "drizzle-orm";
import { generateToken, hashToken } from "./invite";
import * as schema from "./db/schema";
import type { Candidate } from "./db/schema";

type Treatment =
  /** Stays on the tombstone. The reason says why it is not personal data or why it must stay. */
  | { treatment: "kept"; reason: string }
  /** Reset to the column's default (null when it has none). */
  | { treatment: "cleared" }
  /** Overwritten with a value that carries nothing about the person. */
  | { treatment: "replaced"; value: () => unknown };

/**
 * What deletion does to every column of a candidate row. Typed on the row, so a
 * column added to the schema fails the type check until it is classified here;
 * tests/sysdesign/p2-erasure.test.ts checks the same against the table itself.
 *
 * The decision record (decision, decisionAt, decisionBy) is kept until counsel
 * or the owner sets its retention period; only a recruiter action writes it.
 * Proof that deletion happened is deletedAt and the audit row, which carries a
 * pseudonym, not the candidate.
 */
export const CANDIDATE_COLUMNS: Record<keyof Candidate, Treatment> = {
  id: { treatment: "kept", reason: "The tombstone's key; calendar_events and the job's candidate list refer to it. A random id says nothing about the person." },
  jobId: { treatment: "kept", reason: "Keeps the job's candidate count coherent." },
  name: { treatment: "replaced", value: () => "Deleted candidate" },
  email: { treatment: "replaced", value: () => "deleted@invalid" },
  tokenHash: { treatment: "replaced", value: () => hashToken(generateToken()) }, // the old link can no longer resolve
  tokenExpiresAt: { treatment: "kept", reason: "Link expiry shown in the job's candidate list; a timestamp derived from the invite date, not about the person." },
  tokenConsumedAt: { treatment: "cleared" },
  sessionHash: { treatment: "cleared" },
  status: { treatment: "kept", reason: "The job's candidate list and funnel counts read it; it says how far the link got, not what the person said." },
  consentAt: { treatment: "cleared" },
  mode: { treatment: "cleared" }, // "text" (old interviews only) shows the candidate answered by typing, which can reveal an adjustment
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
  deletedAt: { treatment: "replaced", value: () => new Date() }, // the proof that deletion happened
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
  timeFactor: { treatment: "cleared" }, // extra time is an adjustment
  allowText: { treatment: "cleared" }, // retired typed-answers adjustment; old rows may still hold true
  adjustmentRequestedAt: { treatment: "cleared" },
  noticeVersion: { treatment: "cleared" },
  kind: { treatment: "kept", reason: "AI or meeting interview: the job's candidate list shows it, and it describes the invite, not the person." },
  meetingProvider: { treatment: "kept", reason: "Which meeting platform the invite named; configuration, not about the person." },
  meetingRef: { treatment: "cleared" },
  transcriptRef: { treatment: "cleared" },
  meetingAt: { treatment: "cleared" },
  consentDeclinedAt: { treatment: "cleared" },
  consentWithdrawnAt: { treatment: "cleared" }, // set only by the stage-scoped withdrawal, which overwrites the cleared value on purpose
  transcriptImportedAt: { treatment: "cleared" },
  transcriptSource: { treatment: "cleared" },
  secondRating: { treatment: "cleared" }, // that this interview was picked for a second rating says how it was reviewed
  secondRatingDraw: { treatment: "cleared" },
  applicationId: { treatment: "kept", reason: "Tombstone structure: groups the sessions of one application. A random id with no personal content." },
  stageIndex: { treatment: "kept", reason: "Position of the session in the plan; structure, not about the person." },
  stageId: { treatment: "kept", reason: "Which planned stage the session was; configuration, not about the person." },
  openAt: { treatment: "cleared" }, // when this person was due to attend
  closeAt: { treatment: "cleared" },
  cancelledAt: { treatment: "kept", reason: "A recruiter's cancel time, part of the decision record. It must stay: the partial unique index on (application_id, stage_index) is defined on 'cancelled_at IS NULL', so clearing it on two rows of one index would make erasure fail." },
  missedAt: { treatment: "cleared" }, // a no-show is a fact about the person's behaviour
  unlockedAt: { treatment: "cleared" },
  linkIssuedAt: { treatment: "cleared" },
  unlockedBy: { treatment: "kept", reason: "Staff email that unlocked the stage: part of the decision record, like decisionBy." },
  recording: { treatment: "cleared" }, // what the person agreed to at Join; cleared with the rest of the session
};

type ApplicationRow = typeof schema.applications.$inferSelect;

/**
 * What erasure does to every column of an application row. Typed on the row: a new column fails the type check until
 * it is classified. The application holds no name or email (identity lives on the session rows).
 */
export const APPLICATION_COLUMNS: Record<keyof ApplicationRow, Treatment> = {
  id: { treatment: "kept", reason: "The tombstone's key; sessions refer to it. A random id." },
  jobId: { treatment: "kept", reason: "Keeps the job's application count coherent." },
  mode: { treatment: "kept", reason: "Job configuration copied at invite, not about the person." },
  stages: { treatment: "cleared" }, // the frozen plan, including recruiter-written gaps (free text)
  status: { treatment: "kept", reason: "Counts and funnel read it; it follows the kept decision record." },
  closedAt: { treatment: "cleared" },
  purgeAfter: { treatment: "cleared" },
  createdAt: { treatment: "kept", reason: "When the application was created; ordering and the retention cap." },
  deletedAt: { treatment: "replaced", value: () => new Date() }, // proof that deletion happened
  idempotencyKey: { treatment: "cleared" },
};

type RelatedTreatment =
  /** Rows are deleted in the same batch as the tombstone update. */
  | { treatment: "deleted" }
  /** Rows stay, with the candidate id replaced by a pseudonym and no free text. */
  | { treatment: "pseudonymised" }
  | { treatment: "kept"; reason: string };

/** Names of exported tables that have a `candidateId` column. */
type TablesRefCandidate = { [K in keyof typeof schema]: (typeof schema)[K] extends { candidateId: unknown } ? K : never }[keyof typeof schema];

/**
 * What deletion does to every other table that points at a candidate. Typed on the schema: a new
 * table with a `candidateId` column fails the type check until it is classified here.
 * (The aggregate agreement snapshots carry no candidate id and are kept on purpose.)
 */
export const RELATED_TABLES: Record<TablesRefCandidate, RelatedTreatment> = {
  turns: { treatment: "deleted" },
  integrityEvents: { treatment: "deleted" },
  reports: { treatment: "deleted" }, // includes the hidden AI ("shadow") scores
  ratings: { treatment: "deleted" },
  aiViews: { treatment: "deleted" },
  // The rows go in the erasure batch; their stored files are queued in blob_deletions first (lib/recording/erase.ts).
  recordingPieces: { treatment: "deleted" },
  auditLog: { treatment: "pseudonymised" },
  calendarEvents: { treatment: "kept", reason: "Event ids only, no name, email or link; the maintenance job needs them to finish withdrawing an invitation the provider could not cancel at once." },
};

/** The values a tombstone is overwritten with, from a ledger: defaults for cleared columns, fixed values for replaced ones. */
function tombstoneFrom<T extends Record<string, Treatment>>(ledger: T, columns: Record<string, { hasDefault: boolean; default: unknown }>, label: string): Record<string, unknown> {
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

/**
 * What a candidate (session) row is overwritten with on erasure. One UPDATE that tombstones several rows needs `perRow`:
 * the replaced link hash must differ per row (it is a unique column), so it becomes an expression SQLite evaluates per row.
 */
export const candidateTombstone = (opts: { perRow?: boolean } = {}): Partial<Candidate> => {
  const values = tombstoneFrom(CANDIDATE_COLUMNS, getTableColumns(schema.candidates) as never, "candidates");
  if (opts.perRow) values.tokenHash = sql`lower(hex(randomblob(32)))`;
  return values as Partial<Candidate>;
};

/** What an application row is overwritten with on erasure. */
export const applicationTombstone = (): Partial<ApplicationRow> => tombstoneFrom(APPLICATION_COLUMNS, getTableColumns(schema.applications) as never, "applications") as Partial<ApplicationRow>;
