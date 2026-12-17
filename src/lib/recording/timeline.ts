// Pure: where each piece and turn sits in a recording's playlist, which plays the ready pieces back to back and skips gaps.

export type PlacedPiece = {
  id: string;
  /** Server ms. */
  start: number;
  end: number;
  /** Seconds into the playlist where this piece begins. */
  offset: number;
  durationS: number;
  hasVideo: boolean;
  /** Interviewer sentences the server recreated in this piece. */
  filled: number;
};

export type Gap = {
  /** Seconds into the playlist where the gap sits. */
  at: number;
  /** How much was not recorded, in ms. */
  missingMs: number;
};

const JOIN_TOLERANCE_MS = 1_500;

export function placePieces(pieces: { id: string; startedAt: Date | number | null; durationMs: number | null; hasVideo: boolean; filled: number }[]): { placed: PlacedPiece[]; gaps: Gap[]; totalS: number } {
  const usable = pieces
    .filter((p) => p.startedAt != null && p.durationMs != null && p.durationMs > 0)
    .map((p) => ({ ...p, start: +p.startedAt!, durationMs: p.durationMs! }))
    .sort((a, b) => a.start - b.start);
  const placed: PlacedPiece[] = [];
  const gaps: Gap[] = [];
  let offset = 0;
  for (const p of usable) {
    const prev = placed[placed.length - 1];
    if (prev && p.start - prev.end > JOIN_TOLERANCE_MS) gaps.push({ at: offset, missingMs: p.start - prev.end });
    const start = prev ? Math.max(p.start, prev.end) : p.start;
    const durationS = p.durationMs / 1000;
    placed.push({ id: p.id, start, end: start + p.durationMs, offset, durationS, hasVideo: p.hasVideo, filled: p.filled });
    offset += durationS;
  }
  return { placed, gaps, totalS: offset };
}

/** Seconds into the playlist for a server time. A time in a gap maps to the start of the next piece; before the first, to 0. */
function playlistTimeAt(placed: PlacedPiece[], serverMs: number): number | null {
  if (placed.length === 0) return null;
  for (const p of placed) {
    if (serverMs < p.start) return p.offset;
    if (serverMs <= p.end) return p.offset + (serverMs - p.start) / 1000;
  }
  const last = placed[placed.length - 1]!;
  return last.offset + last.durationS;
}

const LEAD_IN_MS = 800;

type TimedTurn = { seq: number; role: "interviewer" | "candidate"; at: Date | number | null; durationMs: number | null; text: string };

/**
 * Where a turn starts in the playlist, with a short lead-in. An interviewer turn's `at` is just before the voice; a
 * candidate's `at` is the end of the answer, so the answer's duration is taken off. Null: no server time or nothing recorded.
 */
export function turnStart(placed: PlacedPiece[], turn: TimedTurn): number | null {
  if (turn.at == null) return null;
  const back = turn.role === "candidate" ? (turn.durationMs ?? 0) : 0;
  const t = playlistTimeAt(placed, +turn.at - back - LEAD_IN_MS);
  return t == null ? null : Math.max(0, t);
}

/** Every turn's start, in transcript order, never earlier than the start of a turn before it. */
export function turnStarts(placed: PlacedPiece[], turns: TimedTurn[]): { seq: number; start: number | null }[] {
  let last = 0;
  return turns.map((t) => {
    const raw = turnStart(placed, t);
    const start = raw == null ? null : Math.max(raw, last);
    if (start != null) last = start;
    return { seq: t.seq, start };
  });
}

/** The turn being played at playlist time `t`: the last one that started at or before it. */
export function turnAt(starts: { seq: number; start: number | null }[], t: number): number | null {
  let current: number | null = null;
  for (const s of starts) {
    if (s.start == null) continue;
    if (s.start <= t + 0.05) current = s.seq;
    else break;
  }
  return current;
}
