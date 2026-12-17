import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { liveLink } from "@/lib/interview-event";
import { offeredSlots } from "../offered-slots";

const cannotPick = () => Response.json({ error: "This link cannot pick a time." }, { status: 404 });

/** The candidate picks or changes their interview time before it starts. Body: { startsAt: UTC ms }, one of the offered slots. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const now = new Date();
  const link = await liveLink(db, token, now);
  if (!link || link.c.status !== "invited" || link.c.timing !== "pick") return cannotPick();
  const body = (await request.json().catch(() => null)) as { startsAt?: unknown } | null;
  const at = typeof body?.startsAt === "number" ? body.startsAt : NaN;
  if (!offeredSlots(link.c, link.minutes, now.getTime()).includes(at)) return Response.json({ error: "That time is no longer available. Pick another." }, { status: 409 });
  const [row] = await db.update(candidates).set({ scheduledAt: new Date(at) }).where(and(eq(candidates.id, link.c.id), eq(candidates.status, "invited"))).returning({ id: candidates.id });
  if (!row) return cannotPick();
  await audit(db, { actor: "candidate", action: "interview_time_picked", candidateId: link.c.id, jobId: link.c.jobId });
  return Response.json({ ok: true, startsAt: at });
}
