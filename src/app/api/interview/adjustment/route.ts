import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { clientIp, readJson } from "@/lib/http";
import { findByToken, inviteStatus } from "@/lib/invite";
import { withinLimit } from "@/lib/rate-limit";
import { refusalFor } from "@/lib/stages/links";

const body = z.object({ token: z.string().min(20).max(100) });

/**
 * A candidate who cannot answer by voice tells the recruiter from the lobby.
 * It changes nothing by itself: a recruiter has to allow typed answers. The link is not used up.
 */
export async function POST(request: Request) {
  const parsed = body.safeParse(await readJson(request, 1_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const db = await getDb();
  const found = await findByToken(db, parsed.data.token);
  if (!found || found.deletedAt || inviteStatus(found) !== "invited") {
    // Only requests with a bad link are counted, so guessing cannot block a real candidate's request.
    const ip = clientIp(request.headers);
    const allowed = await withinLimit(db, `adjust:ip:${ip}`, ip === "direct" ? 120 : 10, 10 * 60 * 1000);
    return Response.json({ error: allowed ? "This link is not valid." : "Too many attempts. Wait a few minutes and try again." }, { status: allowed ? 410 : 429 });
  }
  // A cancelled stage, or one whose application was rejected or erased, takes no requests. Not counted: the link is genuine.
  const refused = await refusalFor(db, found, new Date(), { checkToken: false });
  if (refused && refused.reason !== "not_open_yet") return Response.json({ error: "This link is not valid." }, { status: 410 });
  const [row] = await db
    .update(candidates)
    .set({ adjustmentRequestedAt: new Date() })
    .where(and(eq(candidates.id, found.id), isNull(candidates.adjustmentRequestedAt)))
    .returning({ id: candidates.id });
  // The action code is the whole record: what was asked is not written to the log.
  if (row) await audit(db, { actor: "candidate", action: "adjustment_requested", candidateId: found.id, jobId: found.jobId });
  return Response.json({ ok: true });
}
