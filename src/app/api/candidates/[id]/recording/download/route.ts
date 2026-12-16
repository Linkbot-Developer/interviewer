import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq, inArray } from "drizzle-orm";
import { recordingPieces } from "@/lib/db/schema";
import { slugify } from "@/lib/ids";
import { logError } from "@/lib/log";
import { ffmpeg } from "@/lib/recording/ffmpeg";
import { buildPlaylist } from "@/lib/recording/playlist";
import { auditOncePerDay, loadRecording, recordingAccess } from "@/lib/recording/review";
import { getStore } from "@/lib/recording/store";

export const maxDuration = 300;

/**
 * The whole recording as one MP4 file, for a candidate's copy of their data or the agency's records. Joined on request
 * (the pieces are copied, not re-encoded) and audited. Not for a blind second rater.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  if (access.blind) return Response.json({ error: "Not available during a blind second rating." }, { status: 403 });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });
  const rec = await loadRecording(access.db, id);
  if (rec.placed.length === 0) return Response.json({ error: "Not found" }, { status: 404 });
  const rows = await access.db
    .select({ id: recordingPieces.id, path: recordingPieces.path })
    .from(recordingPieces)
    .where(and(eq(recordingPieces.candidateId, id), inArray(recordingPieces.id, rec.placed.map((p) => p.id))));
  const pathOf = new Map(rows.map((r) => [r.id, r.path]));

  const dir = await mkdtemp(path.join(tmpdir(), "recdl-"));
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  try {
    for (const p of rec.placed) {
      const stored = pathOf.get(p.id);
      if (!stored) throw new Error("piece missing");
      await store.download(stored, path.join(dir, `${p.id}.m4s`));
    }
    await writeFile(path.join(dir, "all.m3u8"), buildPlaylist(rec.placed, (pieceId) => `${pieceId}.m4s`));
    const out = path.join(dir, "recording.mp4");
    await ffmpeg(["-allowed_extensions", "ALL", "-i", path.join(dir, "all.m3u8"), "-c", "copy", "-movflags", "+faststart", out], 240_000);
    const size = (await stat(out)).size;
    await auditOncePerDay(access.db, access.who.email, access.candidate, "recording_downloaded");
    const stream = createReadStream(out);
    stream.on("close", () => void cleanup());
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename="${slugify(access.candidate.name, "candidate")}-interview.mp4"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    logError("recording.download", error);
    await cleanup();
    return Response.json({ error: "The recording could not be prepared. Try again in a minute." }, { status: 500 });
  }
}
