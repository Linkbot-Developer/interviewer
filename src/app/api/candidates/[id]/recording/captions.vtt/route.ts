import { buildCaptions } from "@/lib/recording/playlist";
import { loadRecording, loadTurnStarts, recordingAccess } from "@/lib/recording/review";

/** Captions from the transcript, placed on the recording's timeline. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  const rec = await loadRecording(access.db, id);
  const { rows, starts } = await loadTurnStarts(access.db, id, rec.placed);
  const speaker = (role: string) => (role === "interviewer" ? "Interviewer" : "Candidate");
  const vtt = buildCaptions(
    rows.map((r, i) => ({ start: starts[i]?.start ?? null, speaker: speaker(r.role), text: r.text })),
    rec.totalS,
  );
  return new Response(vtt, { headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "private, no-store" } });
}
