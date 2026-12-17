import { and, asc, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { blobDeletions, candidates, recordingPieces } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { END_GRACE_MS } from "./config";
import { candidatePrefix, getStore, wholeFilePath } from "./store";

/**
 * Files never block erasure. Erasure deletes the rows and queues the files in one database batch; the files then go as
 * soon as the store answers, retried by the maintenance job with backoff until it does. Each erased candidate's whole
 * folder is also queued once more, a little later: a piece uploaded with a token issued just before the erasure lands
 * after it, and that delayed listing catches it. The store's own expiry (ttlDays, set on every file) is the last resort.
 */

/** Upload tokens last 10 minutes (routes/recording/upload); the folder is listed again after they have all expired. */
export const PREFIX_SWEEP_DELAY_MS = 15 * 60 * 1000;

export async function queueDeletion(db: Db, paths: (string | null | undefined)[], delayMs = 0, now = new Date()) {
  const rows = [...new Set(paths.filter((p): p is string => Boolean(p)))].map((path) => ({ path, attempts: 0, nextAt: new Date(now.getTime() + delayMs) }));
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 200) await db.insert(blobDeletions).values(rows.slice(i, i + 200)).onConflictDoNothing();
}

type PieceFiles = { candidateId: string; id: string; state: string; rawPath: string | null; path: string | null };

/**
 * Every stored file these rows account for: each piece's upload and processed file, and each candidate's whole-interview
 * MP4, whose name follows from the ready pieces alone (wholeFilePath). An older whole file left by a failed clean-up goes
 * with the folder sweep.
 */
function filesOf(rows: PieceFiles[]): string[] {
  const ready = new Map<string, string[]>();
  for (const r of rows) if (r.state === "ready") ready.set(r.candidateId, [...(ready.get(r.candidateId) ?? []), r.id]);
  return [...rows.flatMap((r) => [r.rawPath, r.path]), ...[...ready].map(([cid, ids]) => wholeFilePath(cid, ids))].filter((p): p is string => Boolean(p));
}

const pieceFiles = { candidateId: recordingPieces.candidateId, id: recordingPieces.id, state: recordingPieces.state, rawPath: recordingPieces.rawPath, path: recordingPieces.path };

/** The stored paths of these candidates' recordings. Read before an erasure batch deletes the rows. */
export async function recordingPathsFor(db: Db, candidateIds: string[]): Promise<string[]> {
  if (candidateIds.length === 0) return [];
  return filesOf(await db.select(pieceFiles).from(recordingPieces).where(inArray(recordingPieces.candidateId, candidateIds)));
}

/**
 * Statements to put in an erasure batch: queue the files (now) and each folder (after the token window), and delete the
 * rows. `paths` comes from recordingPathsFor, read just before the batch.
 */
export function recordingErasureStatements(db: Db, candidateIds: string[], paths: string[], now = new Date()) {
  if (candidateIds.length === 0) return [];
  const rows = [
    ...[...new Set(paths)].map((path) => ({ path, attempts: 0, nextAt: now })),
    ...candidateIds.map((id) => ({ path: candidatePrefix(id), attempts: 0, nextAt: new Date(now.getTime() + PREFIX_SWEEP_DELAY_MS) })),
  ];
  return [db.insert(blobDeletions).values(rows).onConflictDoNothing(), db.delete(recordingPieces).where(inArray(recordingPieces.candidateId, candidateIds))] as const;
}

/** Deletes queued files that are due. A failure pushes that path back with backoff (1, 2, 4 … minutes, at most 6 hours). */
export async function flushDeletions(db: Db, opts: { limit?: number; now?: Date } = {}): Promise<number> {
  const store = getStore();
  if (!store) return 0;
  const now = opts.now ?? new Date();
  const due = await db.select().from(blobDeletions).where(lte(blobDeletions.nextAt, now)).orderBy(asc(blobDeletions.nextAt)).limit(opts.limit ?? 100);
  let done = 0;
  for (const row of due) {
    try {
      await store.delete([row.path]);
      await db.delete(blobDeletions).where(eq(blobDeletions.path, row.path));
      done += 1;
    } catch (error) {
      logError("recording.delete", error, { attempts: row.attempts });
      const waitMs = Math.min(6 * 60 * 60 * 1000, 60_000 * 2 ** Math.min(row.attempts, 9));
      await db.update(blobDeletions).set({ attempts: row.attempts + 1, nextAt: new Date(now.getTime() + waitMs) }).where(eq(blobDeletions.path, row.path));
    }
  }
  return done;
}

/**
 * Pieces that will never arrive: started but not uploaded, and the interview finished more than the grace period ago (or
 * the piece is over an hour old). They become `lost`, which the review page shows as a gap.
 */
export async function markLostPieces(db: Db, now = new Date()): Promise<number> {
  const graceEdge = new Date(now.getTime() - END_GRACE_MS);
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const finished = db.select({ id: candidates.id }).from(candidates).where(and(isNotNull(candidates.completedAt), lte(candidates.completedAt, graceEdge)));
  const r = await db
    .update(recordingPieces)
    .set({ state: "lost" })
    .where(and(eq(recordingPieces.state, "open"), or(inArray(recordingPieces.candidateId, finished), lte(recordingPieces.createdAt, hourAgo))));
  return r.rowsAffected;
}

/** For the sweep after erasure: pieces still attached to an erased candidate (a writer racing the batch). */
export async function sweepErasedRecordings(db: Db): Promise<number> {
  const erased = db.select({ id: candidates.id }).from(candidates).where(isNotNull(candidates.deletedAt));
  const late = await db.select(pieceFiles).from(recordingPieces).where(inArray(recordingPieces.candidateId, erased));
  if (late.length === 0) return 0;
  const ids = [...new Set(late.map((r) => r.candidateId))];
  await db.batch([...recordingErasureStatements(db, ids, filesOf(late))] as never);
  await flushDeletions(db).catch((error) => logError("recording.flush", error));
  return late.length;
}

export const pendingDeletions = async (db: Db) => (await db.select({ n: sql<number>`count(*)` }).from(blobDeletions))[0]?.n ?? 0;
