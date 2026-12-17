import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { liveLink } from "@/lib/interview-event";
import { slots } from "@/lib/timing";

/**
 * The candidate picks their interview time from the recruiter's windows, or changes it before the interview starts.
 * Body: { startsAt: UTC ms }. The time must be one of the slots the page offered; the link's token is the only key.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const now = new Date();
  const link = await liveLink(db, token, now);
  if (!link || link.c.status !== "invited" || link.c.timing !== "pick") return Response.json({ error: "This link cannot pick a time." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { startsAt?: unknown } | null;
  const at = typeof body?.startsAt === "number" ? body.startsAt : NaN;
  const offered = slots(link.c.pickWindows ?? [], link.minutes, now.getTime()).filter((t) => t + link.minutes * 60_000 <= link.c.tokenExpiresAt.getTime());
  if (!offered.includes(at)) return Response.json({ error: "That time is no longer available. Pick another." }, { status: 409 });
  // Only while the interview has not started: a started interview keeps the time it had.
  const [row] = await db.update(candidates).set({ scheduledAt: new Date(at) }).where(and(eq(candidates.id, link.c.id), eq(candidates.status, "invited"))).returning({ id: candidates.id });
  if (!row) return Response.json({ error: "This link cannot pick a time." }, { status: 404 });
  await audit(db, { actor: "candidate", action: "interview_time_picked", candidateId: link.c.id, jobId: link.c.jobId });
  return Response.json({ ok: true, startsAt: at });
}
