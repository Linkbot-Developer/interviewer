// Zoom transcript import through a Server-to-Server OAuth app: the AI Companion meeting transcript,
// else the TRANSCRIPT (VTT) file of the cloud recording. Only transcript files are ever downloaded.

import { z } from "zod";
import { readJson } from "@/lib/meetings/http";
import type { TranscriptResult, TranscriptSegment, TranscriptSource } from "@/lib/meetings/transcript-types";
import { authorized, credentials, downloadTranscript, fail, missingCredentials, toDate, unexpected } from "./zoom-client";
import { encodeUuid, parseRef } from "./zoom-ref";

const SCOPE_AI_TRANSCRIPT = "cloud_recording:read:meeting_transcript:admin";
const SCOPE_RECORDING_FILES = "cloud_recording:read:list_recording_files:admin";

const PASTE_UUID_NOTE = "Zoom could not list the sessions of this meeting ID, so it gave the latest one. For a recurring or personal room, paste the meeting UUID instead.";
const NOT_READY_MESSAGE = "Zoom is still preparing this transcript. Try again in a few minutes.";

type Unavailable = { denied?: string };
type Found = { segments: TranscriptSegment[]; startedAt: Date | null; note?: string };
type Outcome = Found | Unavailable;
type Session = { uuid: string; start: Date | null };

const aiTranscript = z.object({
  can_download: z.boolean(),
  download_url: z.string().nullish(),
  download_restriction_reason: z.string().nullish(),
});

const recordingList = z.object({
  start_time: z.string().optional(),
  recording_files: z
    .array(z.object({ file_type: z.string().optional(), status: z.string().optional(), download_url: z.string().optional(), recording_start: z.string().optional() }))
    .optional(),
});

const instanceList = z.object({ meetings: z.array(z.object({ uuid: z.string().min(1), start_time: z.string().optional() })).optional() });

const pastMeeting = z.object({ start_time: z.string().optional() });

/** The AI Companion transcript of the meeting. */
async function viaAiCompanion(meetingId: string): Promise<Outcome> {
  const res = await authorized((base) => `${base}/v2/meetings/${meetingId}/transcript`);
  if (res.status === 403) {
    return { denied: `the Zoom app needs the scope ${SCOPE_AI_TRANSCRIPT}, and the Zoom account needs AI Companion meeting summary switched on with hosts allowed to keep transcripts` };
  }
  if (res.status === 404) return {};
  if (!res.ok) throw unexpected(res);

  const parsed = aiTranscript.safeParse(await readJson(res));
  if (!parsed.success) throw fail("Zoom returned an unexpected transcript response.", "failed");
  const { can_download, download_url, download_restriction_reason } = parsed.data;
  if (can_download) {
    if (!download_url) throw fail("Zoom returned an unexpected transcript response.", "failed");
    return { segments: await downloadTranscript(download_url), startedAt: null };
  }
  if (download_restriction_reason === "NOT_READY") throw fail(NOT_READY_MESSAGE, "not_ready");
  return {};
}

/** The TRANSCRIPT files of the cloud recording, joined in time order, each shifted by when its recording began. */
async function viaRecordingFiles(meetingId: string): Promise<Outcome> {
  const res = await authorized((base) => `${base}/v2/meetings/${meetingId}/recordings`);
  if (res.status === 403) return { denied: `the Zoom app needs the scope ${SCOPE_RECORDING_FILES}` };
  if (res.status === 404) return {};
  if (!res.ok) throw unexpected(res);

  const parsed = recordingList.safeParse(await readJson(res));
  if (!parsed.success) throw fail("Zoom returned an unexpected recording response.", "failed");
  const files = (parsed.data.recording_files ?? []).filter((f) => f.file_type === "TRANSCRIPT");
  if (files.length === 0) return {};
  if (files.some((f) => (f.status !== undefined && f.status !== "completed") || !f.download_url)) throw fail(NOT_READY_MESSAGE, "not_ready");

  const startOf = (f: { recording_start?: string }) => toDate(f.recording_start)?.getTime() ?? 0;
  const ordered = [...files].sort((a, b) => startOf(a) - startOf(b));
  const first = startOf(ordered[0]!);
  const segments: TranscriptSegment[] = [];
  for (const file of ordered) {
    const offset = first > 0 && startOf(file) > 0 ? startOf(file) - first : 0;
    segments.push(...(await downloadTranscript(file.download_url!, offset)));
  }
  const startedAt = toDate(parsed.data.start_time) ?? (first > 0 ? new Date(first) : null);
  return {
    segments,
    startedAt,
    note: ordered.length > 1 ? `${ordered.length} transcript files in this meeting were joined in time order.` : undefined,
  };
}

/** Ended sessions of a numeric meeting ID, or null when Zoom will not list them. */
async function listSessions(numericId: string): Promise<Session[] | null> {
  const res = await authorized((base) => `${base}/v2/past_meetings/${numericId}/instances`);
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw unexpected(res);
  const parsed = instanceList.safeParse(await readJson(res));
  if (!parsed.success) throw fail("Zoom returned an unexpected session list.", "failed");
  return (parsed.data.meetings ?? []).map((m) => ({ uuid: m.uuid, start: toDate(m.start_time) }));
}

/** The session that started closest to `near`, else the newest. Sessions without a start time only win when none has one. */
function pickSession(sessions: Session[], near: Date | null): Session {
  const dated = sessions.filter((s): s is Session & { start: Date } => s.start !== null);
  if (dated.length === 0) return sessions[0]!;
  const distance = (s: { start: Date }) => (near ? Math.abs(s.start.getTime() - near.getTime()) : -s.start.getTime());
  return dated.reduce((best, s) => {
    const [a, b] = [distance(s), distance(best)];
    return a < b || (a === b && s.start > best.start) ? s : best;
  });
}

/** When the meeting session started, or null when Zoom does not say. */
async function sessionStart(pathId: string): Promise<Date | null> {
  try {
    const res = await authorized((base) => `${base}/v2/past_meetings/${pathId}`);
    if (!res.ok) return null;
    return toDate(pastMeeting.safeParse(await res.json()).data?.start_time);
  } catch {
    return null;
  }
}

export const zoomTranscripts: TranscriptSource = {
  provider: "zoom",
  label: "Zoom",
  refHint: "Zoom meeting link or ID",

  missing: missingCredentials,

  async fetch(ref, opts): Promise<TranscriptResult> {
    credentials();
    const parsed = parseRef(ref);
    const near = opts.near && !Number.isNaN(opts.near.getTime()) ? opts.near : null;
    const notes: string[] = [];

    let meetingId: string;
    let startedAt: Date | null = null;
    if ("uuid" in parsed) {
      meetingId = encodeUuid(parsed.uuid);
    } else {
      const sessions = await listSessions(parsed.numericId);
      if (sessions && sessions.length > 0) {
        const chosen = pickSession(sessions, near);
        meetingId = encodeUuid(chosen.uuid);
        startedAt = chosen.start;
        if (sessions.length > 1) {
          notes.push(`${sessions.length} sessions of this meeting ID; imported the one that started ${near ? "nearest the planned time" : "most recently"}.`);
        }
      } else {
        meetingId = parsed.numericId;
        notes.push(PASTE_UUID_NOTE);
      }
    }

    const outcomes: Unavailable[] = [];
    for (const source of [viaAiCompanion, viaRecordingFiles]) {
      const outcome = await source(meetingId);
      if ("segments" in outcome) {
        if (outcome.segments.length === 0) throw fail("The Zoom transcript has no spoken text.", "not_found");
        if (outcome.note) notes.push(outcome.note);
        return {
          segments: outcome.segments.sort((a, b) => a.startMs - b.startMs),
          startedAt: startedAt ?? outcome.startedAt ?? (await sessionStart(meetingId)),
          note: notes.length > 0 ? notes.join(" ") : undefined,
        };
      }
      outcomes.push(outcome);
    }

    const denied = outcomes.flatMap((o) => (o.denied ? [o.denied] : []));
    if (denied.length > 0) throw fail(`Zoom did not allow reading this transcript: ${denied.join("; and ")}.`, "forbidden", 403);
    throw fail(
      "Zoom has no transcript for this meeting. If it only just ended, try again in a few minutes; otherwise AI Companion meeting summary or cloud-recording audio transcript was not switched on.",
      "not_found",
      404,
    );
  },
};
