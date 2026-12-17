import { and, asc, eq, inArray, isNotNull, lte, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { blobDeletions, candidates, recordingPieces } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { END_GRACE_MS } from "./config";
import { getStore } from "./store";
import { candidatePrefix, wholeFilePath } from "./store-paths";

const PREFIX_SWEEP_DELAY_MS = 15 * 60 * 1000;
const MAX_RETRY_WAIT_MS = 6 * 60 * 60 * 1000;

const deletionRow = (path: string, nextAt: Date) => ({ path, attempts: 0, nextAt });

const retryWaitMs = (attempts: number) => Math.min(MAX_RETRY_WAIT_MS, 60_000 * 2 ** Math.min(attempts, 9));

export async function queueDeletion(db: Db, paths: (string | null | undefined)[], delayMs = 0, now = new Date()) {
  const nextAt = new Date(now.getTime() + delayMs);
  const rows = [...new Set(paths.filter((p): p is string => Boolean(p)))].map((path) => deletionRow(path, nextAt));
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 200) await db.insert(blobDeletions).values(rows.slice(i, i + 200)).onConflictDoNothing();
}

type PieceFiles = { candidateId: string; id: string; state: string; rawPath: string | null; path: string | null };

/** Every stored file these rows account for: each piece's upload and processed file, and each candidate's whole-interview MP4. */
function filesOf(rows: PieceFiles[]): string[] {
  const files: string[] = [];
  const readyIds = new Map<string, string[]>();
  for (const r of rows) {
    if (r.rawPath) files.push(r.rawPath);
    if (r.path) files.push(r.path);
    if (r.state !== "ready") continue;
    const ids = readyIds.get(r.candidateId);
    if (ids) ids.push(r.id);
    else readyIds.set(r.candidateId, [r.id]);
  }
  for (const [candidateId, ids] of readyIds) files.push(wholeFilePath(candidateId, ids));
  return files;
}

const pieceFiles = { candidateId: recordingPieces.candidateId, id: recordingPieces.id, state: recordingPieces.state, rawPath: recordingPieces.rawPath, path: recordingPieces.path };

/** The stored paths of these candidates' recordings. Read before an erasure batch deletes the rows. */
export async function recordingPathsFor(db: Db, candidateIds: string[]): Promise<string[]> {
  if (candidateIds.length === 0) return [];
  return filesOf(await db.select(pieceFiles).from(recordingPieces).where(inArray(recordingPieces.candidateId, candidateIds)));
}

/** Erasure batch statements: queue the files now and each candidate's folder later, and delete the piece rows. */
export function recordingErasureStatements(db: Db, candidateIds: string[], paths: string[], now = new Date()) {
  if (candidateIds.length === 0) return [];
  const sweepAt = new Date(now.getTime() + PREFIX_SWEEP_DELAY_MS);
  const rows = [...[...new Set(paths)].map((path) => deletionRow(path, now)), ...candidateIds.map((id) => deletionRow(candidatePrefix(id), sweepAt))];
  return [db.insert(blobDeletions).values(rows).onConflictDoNothing(), db.delete(recordingPieces).where(inArray(recordingPieces.candidateId, candidateIds))] as const;
}

/** Deletes the queued files that are due and returns how many went. A failed path is retried later with backoff. */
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
      await db.update(blobDeletions).set({ attempts: row.attempts + 1, nextAt: new Date(now.getTime() + retryWaitMs(row.attempts)) }).where(eq(blobDeletions.path, row.path));
    }
  }
  return done;
}

/** Marks open pieces as lost once the interview finished over END_GRACE_MS ago or the piece is over an hour old. */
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

/** Erases the pieces still attached to erased candidates and returns how many there were. */
export async function sweepErasedRecordings(db: Db): Promise<number> {
  const erased = db.select({ id: candidates.id }).from(candidates).where(isNotNull(candidates.deletedAt));
  const late = await db.select(pieceFiles).from(recordingPieces).where(inArray(recordingPieces.candidateId, erased));
  if (late.length === 0) return 0;
  const ids = [...new Set(late.map((r) => r.candidateId))];
  await db.batch([...recordingErasureStatements(db, ids, filesOf(late))] as never);
  await flushDeletions(db).catch((error) => logError("recording.flush", error));
  return late.length;
}
