import { elevenlabs } from "@ai-sdk/elevenlabs";
import { transcribe } from "ai";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { candidates, turns } from "@/lib/db/schema";
import { STT_CALL_BUDGET, capabilities, models, ttsBackend } from "@/lib/env";
import type { Db } from "@/lib/db";
import { PayloadTooLarge, readBytes } from "@/lib/http";
import { getCandidateSession } from "@/lib/interview/session";
import { logError } from "@/lib/log";
import { issueReceipt } from "@/lib/voice/receipt";

// Vercel rejects request bodies over 4.5 MB before this route runs; stopping at 4 MB keeps the friendly message ours.
const MAX_BYTES = 4 * 1024 * 1024;

/** Seq of the interviewer turn awaiting the candidate's answer, or null when none is open. */
async function openQuestion(db: Db, candidateId: string): Promise<number | null> {
  const [last] = await db.select({ seq: turns.seq, role: turns.role }).from(turns).where(eq(turns.candidateId, candidateId)).orderBy(desc(turns.seq)).limit(1);
  return last?.role === "interviewer" ? last.seq : null;
}

/**
 * Transcribes one spoken answer. The audio is held in memory for this request
 * only and is never written to disk or the database.
 *
 * Returns { text, receipt }. The receipt is the server's proof that this exact text came from
 * here for the question the candidate is answering; the turn route stores an answer as "voice"
 * only when it carries one. `?replyTo=<seq>` is optional: the server already knows which
 * interviewer turn is open, and uses the parameter only to refuse a tab that fell behind.
 */
export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session || session.candidate.status !== "started") return Response.json({ error: "Session not found." }, { status: 401 });
  if (!capabilities().serverStt) return Response.json({ error: "Server transcription is not configured." }, { status: 501 });

  const { db, candidate } = session;
  const claimed = new URL(request.url).searchParams.get("replyTo");
  if (claimed !== null && (!/^\d{1,6}$/.test(claimed) || Number(claimed) !== (await openQuestion(db, candidate.id)))) return Response.json({ error: "That question has already been answered." }, { status: 409 });

  let audio: Uint8Array<ArrayBuffer>;
  try {
    audio = await readBytes(request, MAX_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLarge) return Response.json({ error: "That recording is too long. Please answer in shorter parts." }, { status: 413 });
    return Response.json({ error: "Invalid audio." }, { status: 400 });
  }
  if (audio.byteLength === 0) return Response.json({ error: "Invalid audio." }, { status: 400 });

  const [charged] = await db
    .update(candidates)
    .set({ sttCalls: sql`${candidates.sttCalls} + 1` })
    .where(and(eq(candidates.id, candidate.id), lt(candidates.sttCalls, STT_CALL_BUDGET)))
    .returning({ id: candidates.id });
  if (!charged) return Response.json({ error: "This interview has reached its transcription limit. Please contact the recruiter." }, { status: 429 });

  try {
    const result = await transcribe({ model: ttsBackend() === "elevenlabs" ? elevenlabs.transcription(models.elevenLabsStt()) : models.stt(), audio, abortSignal: AbortSignal.timeout(30_000) });
    const text = result.text.trim();
    const seconds = result.durationInSeconds;
    // The duration is what the provider measured on the audio it received, never a client claim.
    const durationMs = typeof seconds === "number" && Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
    const open = text ? await openQuestion(db, candidate.id) : null;
    const receipt = text && open !== null ? issueReceipt({ candidateId: candidate.id, seq: open, text, durationMs }) : null;
    return Response.json({ text, receipt }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logError("stt", error);
    // A provider outage must not use up the candidate's budget. Only calls that reached the provider and failed are
    // given back; each one is still bounded by the 30 s timeout and the 4 MB body limit.
    await db.update(candidates).set({ sttCalls: sql`max(${candidates.sttCalls} - 1, 0)` }).where(eq(candidates.id, candidate.id));
    return Response.json({ error: "Transcription failed." }, { status: 502 });
  }
}
