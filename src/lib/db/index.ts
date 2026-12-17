import { mkdirSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import * as schema from "./schema";

export type Db = LibSQLDatabase<typeof schema>;

const FILE_PREFIX = "file:";
const isLocalFile = (url: string) => url.startsWith(FILE_PREFIX);

/** Opens a database, applies pending migrations and makes sure the settings row exists. */
export async function openDb(url: string, authToken?: string): Promise<Db> {
  const localFile = isLocalFile(url);
  if (localFile) mkdirSync(path.dirname(path.resolve(url.slice(FILE_PREFIX.length))), { recursive: true });
  // `timeout` is SQLite's busy timeout in ms.
  const db = drizzle({ connection: { url, authToken, timeout: 2_000 }, schema });
  if (localFile) {
    await db.run(sql`PRAGMA secure_delete = ON`);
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
  if (holder.__interviewerDb) return holder.__interviewerDb;
  const opening = openDb(databaseUrl(), databaseAuthToken());
  opening.catch(() => {
    if (holder.__interviewerDb === opening) holder.__interviewerDb = undefined;
  });
  holder.__interviewerDb = opening;
  return opening;
}

/** In a local database file, folds the write-ahead log back into the file and rewrites it so deleted rows leave no trace. */
export async function scrubDeleted(db: Db): Promise<void> {
  if (!isLocalFile(databaseUrl())) return;
  await db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
  await db.run(sql`VACUUM`);
  await db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
}
