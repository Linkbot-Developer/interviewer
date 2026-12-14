import { mkdirSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import * as schema from "./schema";

export type Db = LibSQLDatabase<typeof schema>;

/** Opens a database, applies pending migrations and makes sure the settings row exists. */
export async function openDb(url: string, authToken?: string): Promise<Db> {
  if (url.startsWith("file:")) {
    const file = url.slice("file:".length);
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  // The client keeps a small pool of connections. `timeout` is SQLite's busy
  // timeout: a write waits for another writer to finish instead of failing at once.
  const db = drizzle({ connection: { url, authToken, timeout: 2_000 }, schema });
  if (url.startsWith("file:")) {
    // Overwrite deleted rows with zeros instead of leaving them readable in free pages.
    await db.run(sql`PRAGMA secure_delete = ON`);
    // Write-ahead logging lets candidates' reads proceed while another request writes.
    await db.run(sql`PRAGMA journal_mode = WAL`);
  }
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  await db.insert(schema.settings).values({ id: 1 }).onConflictDoNothing();
  return db;
}

/** DATABASE_URL, or the TURSO_* names the Vercel Marketplace integration sets; else the local file. */
export const databaseUrl = () => process.env.DATABASE_URL?.trim() || process.env.TURSO_DATABASE_URL?.trim() || "file:./data/interviewer.db";
const databaseAuthToken = () => process.env.DATABASE_AUTH_TOKEN?.trim() || process.env.TURSO_AUTH_TOKEN?.trim() || undefined;

// One connection per process, kept across dev hot reloads.
const holder = globalThis as unknown as { __interviewerDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!holder.__interviewerDb) {
    const p = openDb(databaseUrl(), databaseAuthToken());
    // Do not cache a failed connection attempt.
    p.catch(() => {
      if (holder.__interviewerDb === p) holder.__interviewerDb = undefined;
    });
    holder.__interviewerDb = p;
  }
  return holder.__interviewerDb;
}

/**
 * Makes a deletion durable in a local database file: folds the write-ahead log
 * back into the file and rewrites it, so removed text is no longer recoverable
 * from free pages. A hosted database manages its own storage; see COMPLIANCE.md.
 */
export async function scrubDeleted(db: Db): Promise<void> {
  if (!databaseUrl().startsWith("file:")) return;
  await db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
  await db.run(sql`VACUUM`);
  await db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
}

export { schema };
