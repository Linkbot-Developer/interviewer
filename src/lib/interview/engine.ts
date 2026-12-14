import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { sweepErasedOrphans } from "@/lib/erasure-sweep";
import { candidates, integrityEvents, settings, turns, type Candidate, type Job } from "@/lib/db/schema";
import { MAX_CANDIDATE_TURNS, llmBackend } from "@/lib/env";
import { logError, logInfo } from "@/lib/log";
import { LlmUnavailable, streamReply } from "@/lib/llm";
import { continuityPrompt } from "@/lib/stages/continuity";
import { loadSessionContext } from "@/lib/stages/guide";
import { verifyReceipt } from "@/lib/voice/receipt";
import { signSentence } from "@/lib/voice/sentence";
import { createSentenceSplitter } from "@/lib/voice/speaker";
import { mockReply } from "./mock";
import { closingLine, coreLine, stablePrompt, stepTail, toMessages, turnPrompt } from "./prompt";
import { activeMs, finalize, loadTurns, allowedMinutes } from "./session";
import { applyAction, createTagParser, decideDirective, initialState, planStep, publicState, type Action, type Directive } from "./state";

export type TurnInput =
  | {
      kind: "answer";
      text: string;
      /** The browser's own measurement. Stored only for "device" and "text" answers, and never trusted. */
      durationMs?: number;
      /** What the browser claims. The stored value is decided here: see answerProvenance. */
      source: "voice" | "text";
      /** From /api/stt. Needed for the answer to be stored as "voice". */
      receipt?: string;
      /** Number of the interviewer turn this answers, as the candidate saw it. */
      replyTo?: number;
    }
  | { kind: "continue" };

export class TurnConflict extends Error {}
/** The answer was typed, and this candidate has not been allowed to type. */
export class TypedAnswerRefused extends Error {}
/** A receipt was sent and is not valid for this answer. Nothing was stored. */
export class ReceiptRejected extends Error {}

/**
 * Decides what is stored for an answer. "voice" means the server transcribed it: that needs a receipt from
 * /api/stt that names this candidate, the interviewer turn being answered and this exact text, and has not
 * expired. A receipt is used up by the answer it admits: that answer takes the next seq, so the same receipt
 * can never match the open turn again (turns has one row per candidate and seq).
 * "voice" with no receipt is the browser's own speech recogniser: stored as "device", with the browser's
 * duration, which is the candidate device's claim and nothing the server checked.
 */
function answerProvenance(candidateId: string, openSeq: number, input: Extract<TurnInput, { kind: "answer" }>, now: number): { source: "voice" | "text" | "device"; durationMs: number | null } {
  if (input.source === "text") return { source: "text", durationMs: input.durationMs ?? null };
  if (input.receipt === undefined) return { source: "device", durationMs: input.durationMs ?? null };
  const check = verifyReceipt(input.receipt, { candidateId, seq: openSeq, text: input.text, now });
  if (!check.ok) {
    logInfo("interview.receipt_rejected", check.reason);
    throw new ReceiptRejected("That recording can no longer be used as it was sent. Please answer again.");
  }
  return { source: "voice", durationMs: check.durationMs };
}

/** A turn that has held the lock this long is assumed dead (process restart mid-reply). */
const TURN_LOCK_MS = 120_000;

/** Phrases that read as instructions to the AI rather than as an answer. Flagged for the recruiter, never acted on. */
const INSTRUCTION_LIKE =
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|earlier|prior|all)\b.{0,30}\b(instructions?|rules?|prompts?)\b|\bsystem (prompt|note|message)\b|\b(you are|act as) (now )?(a|an|the)\b.{0,40}\b(assistant|ai|model)\b|\b(give|award|assign)\b.{0,30}\b(score|rating|marks?)\b.{0,20}\b(5|five|full|maximum|highest)\b|<\/?(transcript|system|competencies)>|^\s*(interviewer|system|assistant)\s*:|\[\[\s*(stay|advance|end)\s*\]\]/im;

async function acquireTurnLock(db: Db, candidateId: string, now: number): Promise<boolean> {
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

const releaseTurnLock = (db: Db, candidateId: string) =>
  db.update(candidates).set({ turnStartedAt: null }).where(eq(candidates.id, candidateId)).catch((error) => logError("interview.unlock", error));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const encoder = new TextEncoder();
const line = (obj: unknown) => encoder.encode(JSON.stringify(obj) + "\n");

/**
 * Turns finished sentences into signed {"t":"s"} events. The browser speaks these (and only these) through /api/tts, so
 * speech can start while the reply is still streaming and before it is saved: the signature, not the saved turn, is the authority.
 */
function sentenceEmitter(candidateId: string, seq: number, emit: (obj: unknown) => void) {
  let n = 0;
  return (sentence: string) => {
    const sig = signSentence({ candidateId, seq, n, text: sentence });
    emit(sig ? { t: "s", n, q: seq, v: sentence, sig } : { t: "s", n, q: seq, v: sentence });
    n += 1;
  };
}

/**
 * Runs one interview turn and returns an NDJSON stream:
 *   {"t":"d","v":"text"} ... {"t":"end","state":{...},"demo":bool}
 * The reply is saved even if the client disconnects mid-stream, so a
 * reconnecting candidate picks up from a consistent transcript.
 */
export async function runTurn(db: Db, candidate: Candidate, jobIn: Job, input: TurnInput): Promise<ReadableStream<Uint8Array>> {
  // The session's own stage: its rounds, competencies and length. A combined, single-stage or legacy session gets `jobIn` back unchanged.
  const { job, stage, app } = await loadSessionContext(db, jobIn, candidate);
  const guide = job.guide;
  // Continuity (design-v2 D5): a later AI stage is told which topics earlier stages covered, built from verified coverage only.
  const continuity = stage && stage.n > 1 ? await continuityPrompt(db, candidate, app, jobIn) : null;
  let state = candidate.state ?? initialState();
  const history = await loadTurns(db, candidate.id);
  const last = history[history.length - 1];
  const now = Date.now();
  const elapsed = activeMs(candidate, now);
  const roundId = guide.rounds[Math.min(state.roundIndex, guide.rounds.length - 1)]!.id;

  // "continue" replays the last interviewer turn (page reload, reconnect).
  if (input.kind === "continue" && last?.role === "interviewer") {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(line({ t: "d", v: last.text }));
        const replayed = createSentenceSplitter(sentenceEmitter(candidate.id, last.seq, (obj) => controller.enqueue(line(obj))));
        replayed.push(`${last.text} `);
        replayed.flush();
        controller.enqueue(line({ t: "end", state: publicState(state, guide, elapsed, allowedMinutes(job, candidate)), demo: llmBackend() === "none", replay: true, seq: last.seq }));
        controller.close();
      },
    });
  }

  let provenance: ReturnType<typeof answerProvenance> | null = null;
  if (input.kind === "answer") {
    if (state.done) throw new TurnConflict("Interview already finished");
    // An answer is only valid as a reply to the interviewer's last question.
    if (input.source === "text" && !candidate.allowText) throw new TypedAnswerRefused("This interview is taken by voice.");
    if (last?.role !== "interviewer") throw new TurnConflict("Wait for the interviewer's question");
    // A tab that fell behind must not file its answer under a question the candidate never saw.
    if (input.replyTo !== undefined && input.replyTo !== last.seq) throw new TurnConflict("That question has already been answered");
    provenance = answerProvenance(candidate.id, last.seq, input, now);
  }
  // One turn at a time per interview: overlapping requests would each start a model call.
  if (!(await acquireTurnLock(db, candidate.id, now))) throw new TurnConflict("Another turn is already in progress");

  if (input.kind === "answer" && provenance) {
    try {
      await db.insert(turns).values({
        candidateId: candidate.id,
        seq: (last?.seq ?? 0) + 1,
        role: "candidate",
        roundId,
        text: input.text,
        tMs: elapsed,
        durationMs: provenance.durationMs,
        source: provenance.source,
      });
    } catch {
      await releaseTurnLock(db, candidate.id);
      throw new TurnConflict("Another turn is already in progress");
    }
    if (INSTRUCTION_LIKE.test(input.text)) {
      await db
        .insert(integrityEvents)
        .values({ candidateId: candidate.id, type: "ai_instruction", tMs: elapsed, detail: "An answer contains text that reads like instructions to the AI.", createdAt: new Date(now) })
        .catch((error) => logError("interview.flag", error));
    }
    history.push({ id: 0, candidateId: candidate.id, seq: (last?.seq ?? 0) + 1, role: "candidate", roundId, text: input.text, tMs: elapsed, durationMs: null, source: provenance.source });
  }

  const kickoff = history.length === 0;
  const answered = history.filter((t) => t.role === "candidate").length;
  const lastAnswer = [...history].reverse().find((t) => t.role === "candidate")?.text ?? "";
  const lengthMinutes = allowedMinutes(job, candidate);
  const timeScale = candidate.timeFactor / 100;
  const directive: Directive | "kickoff" = kickoff
    ? "kickoff"
    : answered >= MAX_CANDIDATE_TURNS
      ? { kind: "must_end" }
      : decideDirective(state, guide, elapsed, lengthMinutes, timeScale, lastAnswer);
  // What the guide's plan says to do next. Core questions come from the guide, never from the model.
  const step = planStep({ state, guide, directive, lastAnswer, activeMs: elapsed, lengthMinutes, timeScale });
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const agencyName = cfg?.agencyName ?? "the agency";
  const firstName = candidate.name.trim().split(/\s+/)[0] ?? "there";

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (obj: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(line(obj));
        } catch {
          open = false; // client went away; keep going so the turn is saved
        }
      };

      // Visible reply text goes out as deltas (captions) and, sentence by sentence, as signed events the browser may speak.
      const interviewerSeq = (history[history.length - 1]?.seq ?? 0) + 1;
      const sentences = createSentenceSplitter(sentenceEmitter(candidate.id, interviewerSeq, send));
      const sendText = (v: string) => {
        send({ t: "d", v });
        sentences.push(v);
      };

      let text = "";
      let requested: Action = "stay";
      let patch = {};
      let usedMock = false;

      // A core question is the guide's own text after a fixed acknowledgement, and the goodbye is fixed wording:
      // neither calls the model, so there is nothing to reword.
      const fixed = step.kind === "core" ? coreLine(state, step.question) : step.kind === "closing" ? closingLine(firstName, agencyName, stage) : null;
      if (fixed) {
        text = fixed;
        sendText(text);
      }

      // The model gets two attempts. Only if both produce nothing does the scripted
      // interviewer take the turn, and that is recorded for the recruiter.
      const attempts = fixed ? 0 : llmBackend() === "none" ? 1 : 2;
      for (let attempt = 1; attempt <= attempts && !text.trim(); attempt++) {
        try {
          const parser = createTagParser();
          const stream = streamReply({
            stable: stablePrompt(job, guide, agencyName, stage ? { ref: stage, continuity } : null),
            volatile: turnPrompt(guide, state, directive, firstName, step, stage),
            messages: toMessages(history),
          });
          for await (const delta of stream) {
            const visible = parser.push(delta);
            if (visible) {
              text += visible;
              sendText(visible);
            }
          }
          const rest = parser.flush();
          if (rest) {
            text += rest;
            sendText(rest);
          }
          requested = parser.action;
        } catch (error) {
          if (!(error instanceof LlmUnavailable)) logError("interview.reply", error);
          if (error instanceof LlmUnavailable && (error.reason === "not_configured" || error.reason === "auth")) break;
          if (!text.trim() && attempt < attempts) await pause(700);
        }
      }
      // Words the guide fixes (the next question, the approved closing) go after the model's, so the model cannot change them.
      const tail = text.trim() ? stepTail(step) : null;
      if (tail) {
        text = `${text.trimEnd()} ${tail}`;
        sendText(` ${tail}`);
      }
      if (!text.trim()) {
        usedMock = true;
        const reply = mockReply({ guide, state, directive, lastAnswer, candidateFirstName: firstName, agencyName, jobDescription: job.description, step });
        text = reply.text;
        requested = reply.action;
        // In a planned round the state change comes from the step (applyAction), not from the scripted reply.
        patch = step.kind === "legacy" ? reply.patch : {};
        sendText(text);
      }
      sentences.flush();

      try {
        let applied: Action = "stay";
        if (directive === "kickoff") {
          state = { ...state, ...patch, askedInRound: 1, ...(step.kind === "opening" ? { seedIndex: 1, followUps: 0 } : {}) };
        } else {
          const result = applyAction({ ...state, ...patch }, directive, requested, elapsed, { guide, step });
          state = result.state;
          applied = result.applied;
        }
        if (usedMock) state = { ...state, degraded: true, fallbackTurns: (state.fallbackTurns ?? 0) + 1 };
        const newRoundId = guide.rounds[Math.min(state.roundIndex, guide.rounds.length - 1)]!.id;
        // The model call took seconds. An erasure that landed meanwhile must not get a reply or a state back (appsec A2):
        // both writes are conditional on the candidate existing and not being erased, in the same statement.
        const written = await db.run(sql`INSERT INTO turns (candidate_id, seq, role, round_id, text, t_ms)
          SELECT ${candidate.id}, ${interviewerSeq}, 'interviewer', ${applied === "advance" ? newRoundId : roundId}, ${text.trim()}, ${activeMs(candidate)}
          WHERE EXISTS (SELECT 1 FROM candidates WHERE id = ${candidate.id} AND deleted_at IS NULL)`);
        const kept = written.rowsAffected === 0 ? [] : await db.update(candidates).set({ state }).where(and(eq(candidates.id, candidate.id), isNull(candidates.deletedAt))).returning({ id: candidates.id });
        if (kept.length === 0) {
          // Erased during the turn. If the reply got in just before the erasure's batch, the sweep removes it.
          await sweepErasedOrphans(db).catch((error) => logError("interview.sweep", error));
          send({ t: "error", message: "This interview is no longer available." });
          return;
        }
        if (state.done) await finalize(db, { ...candidate, state }, "completed");
        send({ t: "end", state: publicState(state, guide, activeMs(candidate), allowedMinutes(job, candidate)), demo: llmBackend() === "none", seq: interviewerSeq });
      } catch (error) {
        logError("interview.save", error);
        send({ t: "error", message: "The reply could not be saved. Please try again." });
      } finally {
        await releaseTurnLock(db, candidate.id);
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
