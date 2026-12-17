// The recruiter's side: which pieces make up a candidate's recording, where each turn is in it, and who may see what.

import { and, asc, eq, gte, sql } from "drizzle-orm";
import { audit, type AuditAction } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { auditLog, candidates, recordingPieces, turns, type Candidate, type PiecePlaylist } from "@/lib/db/schema";
import { isBlindSecondRater } from "@/lib/review/ledger";
import { placePieces, turnStarts, type Gap, type PlacedPiece } from "./timeline";

export type RecordingSummary = {
  placed: (PlacedPiece & { playlist: PiecePlaylist })[];
  gaps: Gap[];
  totalS: number;
  /** Pieces still on their way or being processed: the page says the recording is not complete yet. */
  pending: number;
  /** Pieces that never arrived or could not be processed. Their time shows as a gap. */
  missing: number;
  /** The candidate's browser said it could not record (from the start, or from some point on). */
  unrecorded: boolean;
};

export async function loadRecording(db: Db, candidateId: string): Promise<RecordingSummary> {
  const rows = await db.select().from(recordingPieces).where(eq(recordingPieces.candidateId, candidateId)).orderBy(asc(recordingPieces.seq));
  const ready = rows.filter((r) => r.state === "ready" && r.playlist && r.path);
  const { placed, gaps, totalS } = placePieces(ready.map((r) => ({ id: r.id, startedAt: r.startedAt, durationMs: r.durationMs, hasVideo: r.hasVideo, filled: r.filled })));
  const byId = new Map(ready.map((r) => [r.id, r.playlist!]));
  return {
    placed: placed.map((p) => ({ ...p, playlist: byId.get(p.id)! })),
    gaps,
    totalS,
    pending: rows.filter((r) => r.state === "open" || r.state === "uploaded").length,
    missing: rows.filter((r) => r.state === "lost" || r.state === "failed").length,
    unrecorded: rows.some((r) => r.state === "unrecorded"),
  };
}

/** Each turn's start in seconds, for the transcript's time links and captions. */
export async function loadTurnStarts(db: Db, candidateId: string, placed: PlacedPiece[]) {
  const rows = await db
    .select({ seq: turns.seq, role: turns.role, at: turns.at, durationMs: turns.durationMs, text: turns.text })
    .from(turns)
    .where(eq(turns.candidateId, candidateId))
    .orderBy(asc(turns.seq));
  return { rows, starts: turnStarts(placed, rows) };
}

export type RecordingAccess = { db: Db; who: { email: string; userId: string | null }; candidate: Candidate; blind: boolean };

/** A signed-in recruiter and a candidate that is not erased. A blind second rater hears the recording but is not shown the video. */
export async function recordingAccess(candidateId: string): Promise<RecordingAccess | Response> {
  const who = await getRecruiter();
  if (!who) return Response.json({ error: "Not signed in" }, { status: 401 });
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate || candidate.deletedAt || candidate.recording !== "on") return Response.json({ error: "Not found" }, { status: 404 });
  const viewer = { email: who.email, userId: who.userId ?? null };
  return { db, who: viewer, candidate, blind: await isBlindSecondRater(db, candidate, viewer) };
}

/** At most one audit row a day for each person and candidate: watching means many requests. */
export async function auditOncePerDay(db: Db, actor: string, candidate: Candidate, action: Extract<AuditAction, "recording_viewed" | "recording_downloaded">, now = new Date()) {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [seen] = await db
    .select({ n: sql<number>`1` })
    .from(auditLog)
    .where(and(eq(auditLog.actor, actor), eq(auditLog.candidateId, candidate.id), eq(auditLog.action, action), gte(auditLog.createdAt, since)))
    .limit(1);
  if (!seen) await audit(db, { actor, action, candidateId: candidate.id, jobId: candidate.jobId });
}

/** What the review page's player needs. Null when nothing has been recorded or is on its way. */
export async function recordingView(db: Db, candidateId: string, blind: boolean) {
  const rec = await loadRecording(db, candidateId);
  // Nothing recorded at all (the browser could not record, or never reached the server): the review page keeps its usual
  // layout and says so in a note. A browser that stopped partway is shown with the player.
  if (rec.placed.length === 0 && rec.pending === 0 && rec.missing === 0) return null;
  const { starts } = await loadTurnStarts(db, candidateId, rec.placed);
  const base = `/api/candidates/${encodeURIComponent(candidateId)}/recording`;
  return {
    // Null until a piece is ready. The count is in the link so the player reloads when the page refreshes with more.
    playlistUrl: rec.placed.length > 0 ? `${base}/index.m3u8?parts=${rec.placed.length}` : null,
    captionsUrl: `${base}/captions.vtt`,
    downloadUrl: blind ? null : `${base}/download`,
    starts: starts.filter((s): s is { seq: number; start: number } => s.start != null),
    gaps: rec.gaps,
    totalS: rec.totalS,
    pending: rec.pending,
    missing: rec.missing,
    unrecorded: rec.unrecorded,
    recreated: rec.placed.some((p) => p.filled > 0),
    audioOnly: blind,
  };
}

export const pieceUrl =(candidateId: string, pieceId: string) => `/api/candidates/${encodeURIComponent(candidateId)}/recording/${encodeURIComponent(pieceId)}`;
