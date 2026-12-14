import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { integrityEvents } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { activeMs, getCandidateSession } from "@/lib/interview/session";

// Integrity signals reported by the candidate's browser. They are disclosed in
// the lobby and shown to the recruiter as timestamped flags, nothing more.
const body = z.object({
  type: z.enum(["tab_hidden", "window_blur", "paste", "copy", "shortcut", "typed_text", "extra_display", "long_silence", "camera_off"]),
  detail: z.string().max(200).optional(),
  // typed_text: how many characters were typed. The characters themselves are never stored.
  count: z.number().int().min(0).max(1000).optional(),
});

const MAX_EVENTS = 600;

export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  const { db, candidate } = session;
  if (candidate.status !== "started") return Response.json({ ok: true });

  const parsed = body.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });

  const [existing] = await db.select({ n: count() }).from(integrityEvents).where(eq(integrityEvents.candidateId, candidate.id));
  if ((existing?.n ?? 0) < MAX_EVENTS) {
    let detail = parsed.data.detail ?? null;
    if (parsed.data.type === "typed_text") {
      // Only the amount. An older client sends the text itself: it is counted here and dropped.
      const typed = parsed.data.count ?? parsed.data.detail?.length ?? 0;
      if (typed === 0) return Response.json({ ok: true });
      detail = `${typed} ${typed === 1 ? "character" : "characters"} typed`;
    }
    await db.insert(integrityEvents).values({
      candidateId: candidate.id,
      type: parsed.data.type,
      tMs: activeMs(candidate),
      detail,
      createdAt: new Date(),
    });
  }
  return Response.json({ ok: true });
}
