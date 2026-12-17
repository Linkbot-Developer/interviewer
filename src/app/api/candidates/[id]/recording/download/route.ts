import { slugify } from "@/lib/ids";
import { logError } from "@/lib/log";
import { auditOncePerDay, recordingAccess } from "@/lib/recording/review";
import { getStore } from "@/lib/recording/store";
import { saveWhole } from "@/lib/recording/whole";

// Usually the file is already stored when the interview ends; joining it here, when it is not, takes well under a minute.
export const maxDuration = 300;

/**
 * The whole recording as one MP4 file, for a candidate's copy of their data or the agency's records. Served from the store,
 * where it is kept beside the pieces (lib/recording/whole.ts); made and stored first if it is not there yet. Range requests
 * are passed on, so a download can resume. Audited; not for a blind second rater.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  if (access.blind) return Response.json({ error: "Not available during a blind second rating." }, { status: 403 });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });

  let whole: Awaited<ReturnType<typeof saveWhole>>;
  try {
    whole = await saveWhole(access.db, id, { force: true, timeoutMs: 270_000 });
  } catch (error) {
    logError("recording.download", error);
    return Response.json({ error: "The recording could not be prepared. Try again in a minute." }, { status: 500 });
  }
  if (whole.state === "too_large") return Response.json({ error: "This recording is too long to download as one file. It plays in full on the review page." }, { status: 413 });
  if (!whole.key) return Response.json({ error: "Not found" }, { status: 404 });
  const file = await store.read(whole.key, request.headers.get("range"));
  // Replaced by a newer file a moment ago (a piece became ready): the next try gets that one.
  if (!file) return Response.json({ error: "The recording was just updated. Try again." }, { status: 409 });
  await auditOncePerDay(access.db, access.who.email, access.candidate, "recording_downloaded");

  const headers = new Headers({
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Content-Disposition": `attachment; filename="${slugify(access.candidate.name, "candidate")}-interview.mp4"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (file.contentLength != null) headers.set("Content-Length", String(file.contentLength));
  if (file.contentRange) headers.set("Content-Range", file.contentRange);
  return new Response(file.body, { status: file.status, headers });
}
