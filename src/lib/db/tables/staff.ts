import { sqliteTable, text, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { timestampMs } from "./columns";

export const USER_ROLES = ["admin", "recruiter"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Staff accounts. The RECRUITER_EMAIL / RECRUITER_PASSWORD_HASH login is not a row here: it is the bootstrap administrator. */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(), // lower-cased by the application
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(), // scrypt, "salt:hash" in hex
    role: text("role").$type<UserRole>().notNull().default("recruiter"),
    createdAt: timestampMs("created_at").notNull(),
    createdBy: text("created_by").notNull(), // email of the administrator who created the account
    disabledAt: timestampMs("disabled_at"),
    passwordChangedAt: timestampMs("password_changed_at").notNull(),
  },
  (t) => [uniqueIndex("users_email").on(t.email)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    createdAt: timestampMs("created_at").notNull(),
    expiresAt: timestampMs("expires_at").notNull(),
    revokedAt: timestampMs("revoked_at"),
    userId: text("user_id").references(() => users.id), // null for the bootstrap administrator
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * A recruiter's private calendar subscription: the URL /feed/<token> lists scheduled interviews in any calendar app.
 * One active link per owner email; only the token's hash is stored.
 */
export const calendarFeeds = sqliteTable(
  "calendar_feeds",
  {
    id: text("id").primaryKey(),
    ownerEmail: text("owner_email").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestampMs("created_at").notNull(),
    revokedAt: timestampMs("revoked_at"),
  },
  (t) => [uniqueIndex("calendar_feeds_token_hash").on(t.tokenHash), index("calendar_feeds_owner").on(t.ownerEmail)],
);
