import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { StoredReport } from "@/lib/report/schema";
import { timestampMs } from "./columns";
import { candidates, jobs } from "./interviews";

export const reports = sqliteTable("reports", {
  candidateId: text("candidate_id").primaryKey().references(() => candidates.id),
  report: text("report", { mode: "json" }).$type<StoredReport>().notNull(),
  source: text("source").notNull(), // model slug or "heuristic"
  createdAt: timestampMs("created_at").notNull(),
});

/** Reviewer ratings, append-only (a trigger in migration 0009 refuses updates). A re-rating is a new row; the latest wins. */
export const ratings = sqliteTable(
  "ratings",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    jobId: text("job_id").notNull().references(() => jobs.id),
    competencyId: text("competency_id").notNull(),
    /** 1-5, or null for "no evidence". */
    score: integer("score"),
    raterEmail: text("rater_email").notNull(),
    /** Null for the bootstrap administrator, who is not a row in users. */
    raterUserId: text("rater_user_id"),
    role: text("role", { enum: ["first", "second"] }).notNull(),
    /** When this rater first saw AI numbers for this candidate, if they had before this rating. Null: rated blind. */
    sawAiAt: timestampMs("saw_ai_at"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("ratings_candidate").on(t.candidateId), index("ratings_job_role").on(t.jobId, t.role)],
);

/** The first time each rater was shown AI numbers for a candidate. */
export const aiViews = sqliteTable(
  "ai_views",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    /** The rater's user id, or "email:<address>" for the bootstrap administrator. */
    viewerKey: text("viewer_key").notNull(),
    firstAt: timestampMs("first_at").notNull(),
  },
  (t) => [uniqueIndex("ai_views_candidate_viewer").on(t.candidateId, t.viewerKey)],
);

/** Aggregate figures from the agreement report. No candidate id, no text, nobody's name. */
export const agreementSnapshots = sqliteTable(
  "agreement_snapshots",
  {
    id: text("id").primaryKey(),
    /** UTC months (YYYY-MM), first and last inclusive. Periods are merged until each holds at least 5 pairs. */
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    /** A competency id, or "*" for all competencies pooled. */
    competencyId: text("competency_id").notNull(),
    statistic: text("statistic").notNull(), // "icc_2_1" (a = first rater, b = second) or "ai_minus_first" (a = AI score, b = first rater)
    nPairs: integer("n_pairs").notNull(),
    raters: integer("raters").notNull(),
    /** Moment sums over the n pairs (a, b are the two scores compared). */
    sa: real("sa").notNull().default(0),
    sb: real("sb").notNull().default(0),
    saa: real("saa").notNull().default(0),
    sbb: real("sbb").notNull().default(0),
    sab: real("sab").notNull().default(0),
    /** Null when there were too few pairs to report a number. */
    estimate: real("estimate"),
    ciLow: real("ci_low"),
    ciHigh: real("ci_high"),
    retentionDays: integer("retention_days").notNull(),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [uniqueIndex("agreement_snapshots_period").on(t.periodStart, t.periodEnd, t.competencyId, t.statistic)],
);

export type Rating = typeof ratings.$inferSelect;
