import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import type { MeetingProvider } from "@/lib/meetings/transcript-types";
import { timestampMs } from "./columns";

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  agencyName: text("agency_name").notNull().default("Linkbot"),
  logo: text("logo"), // data URL (png/jpeg/webp)
  accentColor: text("accent_color").notNull().default("#2F67E0"),
  retentionDays: integer("retention_days").notNull().default(30),
  /** Email address, phone number or URL candidates use for data requests. */
  privacyContact: text("privacy_contact"),
  /** Meeting platforms whose transcripts may be imported for human-led interviews. */
  transcriptProviders: text("transcript_providers", { mode: "json" }).$type<MeetingProvider[]>().notNull().default([]),
  calendarProvider: text("calendar_provider", { enum: ["lark", "google", "microsoft"] }),
  updatedAt: timestampMs("updated_at"),
});

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actor: text("actor").notNull(), // recruiter email, "system", or "candidate"
    action: text("action").notNull(),
    candidateId: text("candidate_id"),
    jobId: text("job_id"),
    detail: text("detail"),
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("audit_candidate").on(t.candidateId), index("audit_created").on(t.createdAt)],
);

/** Fixed-window counters for rate limits, shared by every server process. */
export const rateLimits = sqliteTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: timestampMs("reset_at").notNull(),
});
