import { cookies } from "next/headers";
import { z } from "zod";
import { candidateFromSession, CANDIDATE_COOKIE, findByToken } from "@/lib/invite";
import { readJson } from "@/lib/http";
import { failedAttemptLimit } from "@/lib/rate-limit";
import { getDb, type Db } from "@/lib/db";
import { logError } from "@/lib/log";
import { deleteCandidateData } from "@/lib/retention";

const linkBody = z.object({ token: z.string().min(20).max(100) });

type Withdrawal = { candidateId: string; how: string };

/** The candidate named by an invite link in the body, rate limited per address. Null when the body names none. */
async function withdrawalByLink(db: Db, request: Request): Promise<Withdrawal | Response | null> {
  const parsed = linkBody.safeParse(await readJson(request, 1_000));
  if (!parsed.success) return null;
  const tooMany = await failedAttemptLimit(db, request.headers, "withdraw", { direct: 120, perIp: 10 });
  if (tooMany) return tooMany;
  const found = await findByToken(db, parsed.data.token);
  if (!found || found.deletedAt) return null;
  return { candidateId: found.id, how: "consent withdrawn by the candidate (link)" };
}

/** Consent withdrawal: deletes the candidate's data, found by their interview session or by their invite link. */
export async function POST(request: Request) {
  try {
    const db = await getDb();
    const jar = await cookies();
    const fromSession = await candidateFromSession(db, jar.get(CANDIDATE_COOKIE)?.value, { forWithdraw: true });
    const withdrawal = fromSession ? { candidateId: fromSession.id, how: "consent withdrawn by the candidate" } : await withdrawalByLink(db, request);
    if (withdrawal instanceof Response) return withdrawal;
    if (!withdrawal) return Response.json({ error: "Session not found." }, { status: 401 });
    await deleteCandidateData(db, withdrawal.candidateId, "candidate", withdrawal.how);
    jar.delete(CANDIDATE_COOKIE);
    return Response.json({ ok: true });
  } catch (error) {
    logError("interview.withdraw", error);
    return Response.json({ error: "Could not delete your data just now. Please try again." }, { status: 500 });
  }
}
