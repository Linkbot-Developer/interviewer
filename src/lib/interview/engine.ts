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
import { signSentence, squashSentence } from "@/lib/voice/sentence";
import { createSentenceSplitter } from "@/lib/voice/speaker";
import { mockReply } from "./mock";
import { closingLine, coreLine, fallbackLead, recentOpeners, sharedSentences, stablePrompt, stepTail, toMessages, turnPrompt } from "./prompt";
import { createReplyGuard, type GuardRules } from "./reply-guard";
import { activeMs, finalize, loadTurns, allowedMinutes } from "./session";
import { applyAction, createTagParser, decideDirective, initialState, planStep, publicState, type Action, type Directive, type Step } from "./state";

export type TurnInput =
  | {
      kind: "answer";
      text: string;
      /** The browser's own measurement. Stored only for "device" answers, and never trusted. */
      durationMs?: number;
      /** Interviews are spoken: an answer is always voice. Whether it is stored as "voice" or "device" is decided here: see answerProvenance. */
      source: "voice";
      /** From /api/stt. Needed for the answer to be stored as "voice". */
      receipt?: string;
      /** Number of the interviewer turn this answers, as the candidate saw it. */
      replyTo?: number;
    }
  | { kind: "continue" };

export class TurnConflict extends Error {}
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
function answerProvenance(candidateId: string, openSeq: number, input: Extract<TurnInput, { kind: "answer" }>, now: number): { source: "voice" | "device"; durationMs: number | null } {
  if (input.receipt === undefined) return { source: "device", durationMs: input.durationMs ?? null };
  const check = verifyReceipt(input.receipt, { candidateId, seq: openSeq, text: input.text, now });
  if (!check.ok) {
    logInfo("interview.receipt_rejected", check.reason);
    throw new ReceiptRejected("That recording can no longer be used as it was sent. Please answer again.");
  }
  return { source: "voice", durationMs: check.durationMs };
}

/**
 * What the model's own words may look like for each step. The guide's question is added after them wherever the step has one,
 * so the model's part never asks anything; a free reply asks at most one question.
 */
function guardRules(step: Step, action: Action): GuardRules {
  switch (step.kind) {
    case "hold":
      return { maxWords: 20, questions: 0 };
    case "stop":
      return { maxWords: 40, questions: 0 };
    case "repeat":
      return { maxWords: 25, questions: 0, echo: step.text };
    case "core":
      return { maxWords: 40, questions: 0, echo: `${step.question} ${step.redirect ?? ""}` };
    case "opening":
      return { maxWords: 60, questions: 0, praise: false, echo: step.question };
    case "bridge":
      return { maxWords: 60, questions: 0, echo: step.question };
    case "answer":
      return { maxWords: 70, questions: 0, echo: step.question, restate: step.clarify === true };
    case "probe":
      return action === "redirect" ? { maxWords: 30, questions: 0, echo: step.question } : { maxWords: 50, questions: 1, echo: step.question };
    case "closing":
      return { maxWords: 30, questions: 0 };
    default:
      return { maxWords: 70, questions: 1 };
  }
}

/** A turn that has held the lock this long is assumed dead (process restart mid-reply). */
const TURN_LOCK_MS = 120_000;

/** Phrases that read as instructions to the AI rather than as an answer. Flagged for the recruiter, never acted on. */
const INSTRUCTION_LIKE =
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|earlier|prior|all)\b.{0,30}\b(instructions?|rules?|prompts?)\b|\bsystem (prompt|note|message)\b|\b(you are|act as) (now )?(a|an|the)\b.{0,40}\b(assistant|ai|model)\b|\b(give|award|assign)\b.{0,30}\b(score|rating|marks?)\b.{0,20}\b(5|five|full|maximum|highest)\b|<\/?(transcript|system|competencies)>|^\s*(interviewer|system|assistant)\s*:|\[\[\s*(stay|advance|end)\s*\]\]/im;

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

// Releases only the lock this turn took (`heldSince` is the `now` it acquired with). A turn that outlived its lock must not
// free the lock of the turn that replaced it.
export const releaseTurnLock = (db: Db, candidateId: string, heldSince: number) =>
  db.update(candidates).set({ turnStartedAt: null }).where(and(eq(candidates.id, candidateId), eq(candidates.turnStartedAt, new Date(heldSince)))).catch((error) => logError("interview.unlock", error));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const encoder = new TextEncoder();
const line = (obj: unknown) => encoder.encode(JSON.stringify(obj) + "\n");

/**
 * Turns finished sentences into signed {"t":"s"} events. The browser speaks these (and only these) through /api/tts, so
 * speech can start while the reply is still streaming and before it is saved: the signature, not the saved turn, is the authority.
 */
function sentenceEmitter(candidateId: string, seq: number, emit: (obj: unknown) => void, shared: Set<string>) {
  let n = 0;
  return (sentence: string) => {
    const sig = signSentence({ candidateId, seq, n, text: sentence, shared: shared.has(squashSentence(sentence)) });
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
  // The three reads do not depend on each other, so they share one round trip to the database.
  const [{ job, stage, app }, history, [cfg]] = await Promise.all([
    loadSessionContext(db, jobIn, candidate),
    loadTurns(db, candidate.id),
    db.select().from(settings).where(eq(settings.id, 1)),
  ]);
  const guide = job.guide;
  // Continuity (design-v2 D5): a later AI stage is told which topics earlier stages covered, built from verified coverage only.
  const continuity = stage && stage.n > 1 ? await continuityPrompt(db, candidate, app, jobIn) : null;
  const agencyName = cfg?.agencyName ?? "the agency";
  const firstName = candidate.name.trim().split(/\s+/)[0] ?? "there";
  // Signed as shared, these sentences may be voiced from audio already made for another candidate of the job.
  const shared = sharedSentences(guide, firstName, agencyName, stage);
  let state = candidate.state ?? initialState();
  const last = history[history.length - 1];
  const now = Date.now();
  const elapsed = activeMs(candidate, now);
  const roundId = guide.rounds[Math.min(state.roundIndex, guide.rounds.length - 1)]!.id;

  // "continue" replays the last interviewer turn (page reload, reconnect).
  if (input.kind === "continue" && last?.role === "interviewer") {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(line({ t: "d", v: last.text }));
        const replayed = createSentenceSplitter(sentenceEmitter(candidate.id, last.seq, (obj) => controller.enqueue(line(obj)), shared));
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
        // The server's time for the end of the answer: the recording is placed by it (lib/recording/timeline.ts).
        at: new Date(now),
      });
    } catch {
      await releaseTurnLock(db, candidate.id, now);
      throw new TurnConflict("Another turn is already in progress");
    }
    if (INSTRUCTION_LIKE.test(input.text)) {
      await db
        .insert(integrityEvents)
        .values({ candidateId: candidate.id, type: "ai_instruction", tMs: elapsed, detail: "An answer contains text that reads like instructions to the AI.", createdAt: new Date(now) })
        .catch((error) => logError("interview.flag", error));
    }
    history.push({ id: 0, candidateId: candidate.id, seq: (last?.seq ?? 0) + 1, role: "candidate", roundId, text: input.text, tMs: elapsed, durationMs: null, source: provenance.source, at: new Date(now) });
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
  const step = planStep({ state, guide, directive, lastAnswer, lastInterviewer: last?.role === "interviewer" ? last.text : undefined, activeMs: elapsed, lengthMinutes, timeScale });
  const recent = recentOpeners(history);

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
      const sentences = createSentenceSplitter(sentenceEmitter(candidate.id, interviewerSeq, send, shared));
      const sendText = (v: string) => {
        send({ t: "d", v });
        sentences.push(v);
      };

      let text = "";
      let requested: Action = "stay";
      let patch = {};
      let usedMock = false;
      let failed = false; // the model errored (as opposed to answering with something the guard cut)

      // The goodbye is fixed wording and never calls the model. A core question is the guide's own text; with a model configured it is
      // preceded by a short lead-in written from what the candidate just said, and without one by a fixed acknowledgement.
      const fixed = step.kind === "closing" ? closingLine(firstName, agencyName, stage) : step.kind === "core" && llmBackend() === "none" ? coreLine(state, step.question) : null;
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
          // Only sentences that pass the guard reach the candidate: a line that praises, mentions a score, remarks on the person
          // or asks a second question is dropped, and the guide's own words (or a neutral line) take its place.
          const held: { guard: ReturnType<typeof createReplyGuard> | null } = { guard: null };
          const release = (visible: string) => {
            if (!visible) return;
            held.guard ??= createReplyGuard(guardRules(step, parser.action));
            const ok = held.guard.push(visible);
            if (ok) {
              text += ok;
              sendText(ok);
            }
          };
          const stream = streamReply({
            stable: stablePrompt(job, guide, agencyName, stage ? { ref: stage, continuity } : null),
            volatile: turnPrompt(guide, state, directive, firstName, step, stage, recent),
            messages: toMessages(history),
          });
          // Once the guard has stopped, the rest of the reply would be dropped: leaving the loop closes the stream, so the
          // provider stops writing and the guide's question below goes out now instead of after the model finishes.
          for await (const delta of stream) {
            release(parser.push(delta));
            if (held.guard?.stopped) break;
          }
          release(parser.flush());
          const unfinished = held.guard?.flush();
          if (unfinished) {
            text += unfinished;
            sendText(unfinished);
          }
          if (held.guard?.rejected) logInfo("interview.reply_cut", `${step.kind}:${held.guard.rejected}`);
          requested = parser.action;
        } catch (error) {
          failed = true;
          if (!(error instanceof LlmUnavailable)) logError("interview.reply", error);
          if (error instanceof LlmUnavailable && (error.reason === "not_configured" || error.reason === "auth")) break;
          if (!text.trim() && attempt < attempts) await pause(700);
        }
      }
      // The model could not write this line (or every sentence was cut): a neutral fixed line takes its place and the guide's words still follow.
      if (!text.trim() && !fixed) {
        const lead = fallbackLead(step, state, !failed);
        if (lead) {
          text = lead;
          sendText(text);
          // A follow-up that could not be used asks the guide's question again instead, which costs the probe like any redirect.
          if (step.kind === "probe") requested = "redirect";
        }
      }
      // A follow-up that came out without its question (the question was cut, or the model only acknowledged) would leave the candidate
      // with nothing to answer: the guide's own question is asked again instead, which costs the follow-up like any redirect.
      if (step.kind === "probe" && requested !== "redirect" && text.trim() && !/[?？]/.test(text)) requested = "redirect";
      // Words the guide fixes (the next question, the approved closing) go after the model's, so the model cannot change them.
      const tail = text.trim() ? stepTail(step, requested, state.askedInRound) : null;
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
        // `at` is when this turn's request arrived: the reply is spoken from its first sentence, long before it is saved here.
        const written = await db.run(sql`INSERT INTO turns (candidate_id, seq, role, round_id, text, t_ms, at)
          SELECT ${candidate.id}, ${interviewerSeq}, 'interviewer', ${applied === "advance" ? newRoundId : roundId}, ${text.trim()}, ${activeMs(candidate)}, ${now}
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
