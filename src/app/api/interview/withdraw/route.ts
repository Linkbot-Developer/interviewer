import { cookies } from "next/headers";
import { z } from "zod";
import { candidateFromSession, CANDIDATE_COOKIE, findByToken } from "@/lib/invite";
import { clientIp, readJson } from "@/lib/http";
import { withinLimit } from "@/lib/rate-limit";
import { getDb } from "@/lib/db";
import { logError } from "@/lib/log";
import { deleteCandidateData } from "@/lib/retention";

/**
 * Consent withdrawal: the candidate stops and has their data deleted, during
 * the interview or from the closing screen. No scorecard is produced. Works
 * for as long as the browser still holds the interview session.
 */
export async function POST(request: Request) {
  try {
    const db = await getDb();
    const jar = await cookies();
    // Withdrawing keeps working after a cancel or a rejection: erasing your own data is never refused.
    let candidate = await candidateFromSession(db, jar.get(CANDIDATE_COOKIE)?.value, { forWithdraw: true });
    let how = "consent withdrawn by the candidate";
    if (!candidate) {
      // A stage that has not started has no browser session: the candidate withdraws with the link itself. Every attempt of
      // this kind is counted, so the endpoint cannot be used to probe links.
      const parsed = z.object({ token: z.string().min(20).max(100) }).safeParse(await readJson(request, 1_000));
      if (parsed.success) {
        const ip = clientIp(request.headers);
        if (!(await withinLimit(db, `withdraw:ip:${ip}`, ip === "direct" ? 120 : 10, 10 * 60 * 1000))) {
          return Response.json({ error: "Too many attempts. Wait a few minutes and try again." }, { status: 429 });
        }
        const found = await findByToken(db, parsed.data.token);
        if (found && !found.deletedAt) {
          candidate = found;
          how = "consent withdrawn by the candidate (link)";
        }
      }
    }
    if (!candidate) return Response.json({ error: "Session not found." }, { status: 401 });
    await deleteCandidateData(db, candidate.id, "candidate", how);
    jar.delete(CANDIDATE_COOKIE);
    return Response.json({ ok: true });
  } catch (error) {
    logError("interview.withdraw", error);
    return Response.json({ error: "Could not delete your data just now. Please try again." }, { status: 500 });
  }
}
