import { slugify } from "@/lib/ids";
import { logError } from "@/lib/log";
import { auditOncePerDay, recordingAccess } from "@/lib/recording/review";
import { getStore, storedFileResponse } from "@/lib/recording/store";
import { saveWhole } from "@/lib/recording/whole";

export const maxDuration = 300;

/** The whole recording as one MP4 download, joined and stored first if needed. Range requests are passed on to the store. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  if (access.blind) return Response.json({ error: "Not available during a blind second rating." }, { status: 403 });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });

  const whole = await saveWhole(access.db, id, { force: true, timeoutMs: 270_000 }).catch((error: unknown) => {
    logError("recording.download", error);
    return null;
  });
  if (!whole) return Response.json({ error: "The recording could not be prepared. Try again in a minute." }, { status: 500 });
  if (whole.state === "too_large") return Response.json({ error: "This recording is too long to download as one file. It plays in full on the review page." }, { status: 413 });
  if (!whole.key) return Response.json({ error: "Not found" }, { status: 404 });
  const file = await store.read(whole.key, request.headers.get("range"));
  if (!file) return Response.json({ error: "The recording was just updated. Try again." }, { status: 409 });
  await auditOncePerDay(access.db, access.who.email, access.candidate, "recording_downloaded");

  return storedFileResponse(file, {
    "Content-Type": "video/mp4",
    "Content-Disposition": `attachment; filename="${slugify(access.candidate.name, "candidate")}-interview.mp4"`,
  });
}
