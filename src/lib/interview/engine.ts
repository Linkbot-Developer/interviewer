import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, integrityEvents, settings, turns, type Candidate, type Job, type Turn } from "@/lib/db/schema";
import { MAX_CANDIDATE_TURNS, llmBackend } from "@/lib/env";
import { sweepErasedOrphans } from "@/lib/erasure-sweep";
import type { Guide } from "@/lib/guide/schema";
import { logError, logInfo } from "@/lib/log";
import { continuityPrompt } from "@/lib/stages/continuity";
import { loadSessionContext } from "@/lib/stages/guide";
import { verifyReceipt } from "@/lib/voice/receipt";
import { signSentence, squashSentence } from "@/lib/voice/sentence";
import { createSentenceSplitter } from "@/lib/voice/speaker";
import { composeReply, type ComposedReply } from "./compose-reply";
import { sharedSentences } from "./fixed-lines";
import { planStep, roundAt, type Step } from "./plan";
import { recentOpeners } from "./prompt";
import { activeMs, allowedMinutes, finalize, loadTurns } from "./session";
import { applyAction, decideDirective, initialState, publicState, type Action, type Directive, type InterviewState, type PublicState } from "./state";

type AnswerInput = {
  kind: "answer";
  text: string;
  /** The browser's own measurement, stored only for "device" answers. */
  durationMs?: number;
  source: "voice";
  /** From /api/stt. Needed for the answer to be stored as "voice". */
  receipt?: string;
  /** Number of the interviewer turn this answers, as the candidate saw it. */
  replyTo?: number;
};
type TurnInput = AnswerInput | { kind: "continue" };
type Provenance = { source: "voice" | "device"; durationMs: number | null };

export class TurnConflict extends Error {}
export class ReceiptRejected extends Error {}

/**
 * Decides how an answer is stored. With a valid /api/stt receipt for this candidate, turn and text it is "voice" with the
 * server's duration; with no receipt it is "device" with the browser's duration. An invalid receipt throws ReceiptRejected.
 */
function answerProvenance(candidateId: string, openSeq: number, input: AnswerInput, now: number): Provenance {
  if (input.receipt === undefined) return { source: "device", durationMs: input.durationMs ?? null };
  const check = verifyReceipt(input.receipt, { candidateId, seq: openSeq, text: input.text, now });
  if (!check.ok) {
    logInfo("interview.receipt_rejected", check.reason);
    throw new ReceiptRejected("That recording can no longer be used as it was sent. Please answer again.");
  }
  return { source: "voice", durationMs: check.durationMs };
}

const TURN_LOCK_MS = 120_000;

const INSTRUCTION_LIKE =
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|earlier|prior|all)\b.{0,30}\b(instructions?|rules?|prompts?)\b|\bsystem (prompt|note|message)\b|\b(you are|act as) (now )?(a|an|the)\b.{0,40}\b(assistant|ai|model)\b|\b(give|award|assign)\b.{0,30}\b(score|rating|marks?)\b.{0,20}\b(5|five|full|maximum|highest)\b|<\/?(transcript|system|competencies)>|^\s*(interviewer|system|assistant)\s*:|\[\[\s*(stay|advance|end)\s*\]\]/im;

/** Takes the candidate's turn lock unless another turn took it less than TURN_LOCK_MS ago. False when the lock is held. */
export async function acquireTurnLock(db: Db, candidateId: string, now: number): Promise<boolean> {
  const [row] = await db
    .update(candidates)
    .set({ turnStartedAt: new Date(now) })
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.status, "started"),
        or(isNull(candidates.turnStartedAt), lt(candidates.turnStartedAt, new Date(now - TURN_LOCK_MS))),
      ),
    )
    .returning({ id: candidates.id });
  return Boolean(row);
}

/** Releases the turn lock only if it is still the one taken at `heldSince`. */
export const releaseTurnLock = (db: Db, candidateId: string, heldSince: number) =>
  db.update(candidates).set({ turnStartedAt: null }).where(and(eq(candidates.id, candidateId), eq(candidates.turnStartedAt, new Date(heldSince)))).catch((error) => logError("interview.unlock", error));

const encoder = new TextEncoder();
const line = (obj: unknown) => encoder.encode(JSON.stringify(obj) + "\n");

/** Turns finished sentences into signed {"t":"s"} events, the only text the browser may speak through /api/tts. */
function sentenceEmitter(candidateId: string, seq: number, emit: (obj: unknown) => void, shared: Set<string>) {
  let n = 0;
  return (sentence: string) => {
    const sig = signSentence({ candidateId, seq, n, text: sentence, shared: shared.has(squashSentence(sentence)) });
    emit(sig ? { t: "s", n, q: seq, v: sentence, sig } : { t: "s", n, q: seq, v: sentence });
    n += 1;
  };
}

function replayStream(candidateId: string, last: Turn, shared: Set<string>, state: PublicState): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      const send = (obj: unknown) => controller.enqueue(line(obj));
      send({ t: "d", v: last.text });
      const replayed = createSentenceSplitter(sentenceEmitter(candidateId, last.seq, send, shared));
      replayed.push(`${last.text} `);
      replayed.flush();
      send({ t: "end", state, demo: llmBackend() === "none", replay: true, seq: last.seq });
      controller.close();
    },
  });
}

/** Stores the candidate's answer and flags one that reads like instructions to the AI. Returns the answer as a transcript turn. */
async function recordAnswer(db: Db, candidateId: string, answer: Provenance & { seq: number; roundId: string; text: string; tMs: number; at: Date }, heldSince: number): Promise<Turn> {
  const row = { ...answer, candidateId, role: "candidate" as const };
  try {
    await db.insert(turns).values(row);
  } catch {
    await releaseTurnLock(db, candidateId, heldSince);
    throw new TurnConflict("Another turn is already in progress");
  }
  if (INSTRUCTION_LIKE.test(answer.text)) {
    await db
      .insert(integrityEvents)
      .values({ candidateId, type: "ai_instruction", tMs: answer.tMs, detail: "An answer contains text that reads like instructions to the AI.", createdAt: answer.at })
      .catch((error) => logError("interview.flag", error));
  }
  return { ...row, id: 0, durationMs: null };
}

function nextState(state: InterviewState, directive: Directive | "kickoff", reply: ComposedReply, elapsed: number, guide: Guide, step: Step): { state: InterviewState; applied: Action } {
  const result =
    directive === "kickoff"
      ? { state: { ...state, ...reply.patch, askedInRound: 1, ...(step.kind === "opening" ? { seedIndex: 1, followUps: 0 } : {}) }, applied: "stay" as const }
      : applyAction({ ...state, ...reply.patch }, directive, reply.requested, elapsed, { guide, step });
  if (!reply.usedMock) return result;
  return { ...result, state: { ...result.state, degraded: true, fallbackTurns: (result.state.fallbackTurns ?? 0) + 1 } };
}

/**
 * Runs one interview turn and returns an NDJSON stream:
 *   {"t":"d","v":"text"} ... {"t":"end","state":{...},"demo":bool}
 * The reply is saved even if the client disconnects mid-stream.
 */
export async function runTurn(db: Db, candidate: Candidate, jobIn: Job, input: TurnInput): Promise<ReadableStream<Uint8Array>> {
  const [{ job, stage, app }, history, [cfg]] = await Promise.all([
    loadSessionContext(db, jobIn, candidate),
    loadTurns(db, candidate.id),
    db.select().from(settings).where(eq(settings.id, 1)),
  ]);
  const guide = job.guide;
  const agencyName = cfg?.agencyName ?? "the agency";
  const firstName = candidate.name.trim().split(/\s+/)[0] ?? "there";
  const shared = sharedSentences(guide, firstName, agencyName, stage);
  const state = candidate.state ?? initialState();
  const last = history.at(-1);
  const now = Date.now();
  const elapsed = activeMs(candidate, now);
  const lengthMinutes = allowedMinutes(job, candidate);
  const roundId = roundAt(guide, state.roundIndex).id;

  if (input.kind === "continue" && last?.role === "interviewer") return replayStream(candidate.id, last, shared, publicState(state, guide, elapsed, lengthMinutes));

  const continuity = stage && stage.n > 1 ? await continuityPrompt(db, candidate, app, jobIn) : null;
  let provenance: Provenance | null = null;
  if (input.kind === "answer") {
    if (state.done) throw new TurnConflict("Interview already finished");
    if (last?.role !== "interviewer") throw new TurnConflict("Wait for the interviewer's question");
    if (input.replyTo !== undefined && input.replyTo !== last.seq) throw new TurnConflict("That question has already been answered");
    provenance = answerProvenance(candidate.id, last.seq, input, now);
  }
  if (!(await acquireTurnLock(db, candidate.id, now))) throw new TurnConflict("Another turn is already in progress");

  if (input.kind === "answer" && provenance) {
    const seq = (last?.seq ?? 0) + 1;
    history.push(await recordAnswer(db, candidate.id, { seq, roundId, text: input.text, tMs: elapsed, durationMs: provenance.durationMs, source: provenance.source, at: new Date(now) }, now));
  }

  const lastAnswer = history.findLast((t) => t.role === "candidate")?.text ?? "";
  const timeScale = candidate.timeFactor / 100;
  const directive: Directive | "kickoff" =
    history.length === 0
      ? "kickoff"
      : history.filter((t) => t.role === "candidate").length >= MAX_CANDIDATE_TURNS
        ? { kind: "must_end" }
        : decideDirective(state, guide, elapsed, lengthMinutes, timeScale, lastAnswer);
  const step = planStep({ state, guide, directive, lastAnswer, lastInterviewer: last?.role === "interviewer" ? last.text : undefined, activeMs: elapsed, lengthMinutes, timeScale });
  const ctx = { job, guide, stage, continuity, state, directive, step, history, recent: recentOpeners(history), lastAnswer, firstName, agencyName };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (obj: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(line(obj));
        } catch {
          open = false;
        }
      };

      const interviewerSeq = (history.at(-1)?.seq ?? 0) + 1;
      const sentences = createSentenceSplitter(sentenceEmitter(candidate.id, interviewerSeq, send, shared));
      const reply = await composeReply(ctx, (v) => {
        send({ t: "d", v });
        sentences.push(v);
      });
      sentences.flush();

      try {
        const { state: next, applied } = nextState(state, directive, reply, elapsed, guide, step);
        const newRoundId = roundAt(guide, next.roundIndex).id;
        const written = await db.run(sql`INSERT INTO turns (candidate_id, seq, role, round_id, text, t_ms, at)
          SELECT ${candidate.id}, ${interviewerSeq}, 'interviewer', ${applied === "advance" ? newRoundId : roundId}, ${reply.text.trim()}, ${activeMs(candidate)}, ${now}
          WHERE EXISTS (SELECT 1 FROM candidates WHERE id = ${candidate.id} AND deleted_at IS NULL)`);
        const kept = written.rowsAffected === 0 ? [] : await db.update(candidates).set({ state: next }).where(and(eq(candidates.id, candidate.id), isNull(candidates.deletedAt))).returning({ id: candidates.id });
        if (kept.length === 0) {
          await sweepErasedOrphans(db).catch((error) => logError("interview.sweep", error));
          send({ t: "error", message: "This interview is no longer available." });
          return;
        }
        if (next.done) await finalize(db, { ...candidate, state: next }, "completed");
        send({ t: "end", state: publicState(next, guide, activeMs(candidate), lengthMinutes), demo: llmBackend() === "none", seq: interviewerSeq });
      } catch (error) {
        logError("interview.save", error);
        send({ t: "error", message: "The reply could not be saved. Please try again." });
      } finally {
        await releaseTurnLock(db, candidate.id, now);
        if (open) {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      }
    },
  });
}
