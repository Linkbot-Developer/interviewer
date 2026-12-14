import { and, eq, lt, sql } from "drizzle-orm";
import { candidates } from "@/lib/db/schema";
import { AVATAR_SESSION_BUDGET, capabilities } from "@/lib/env";
import { getCandidateSession } from "@/lib/interview/session";
import { logError } from "@/lib/log";

// Hosted avatar: Simli (https://docs.simli.com/api-reference/simli-webrtc).
// The API key stays here; the browser only receives a session token that is
// valid for 5 minutes, plus ICE servers for the peer connection.
const SIMLI_API = "https://api.simli.ai";

export async function POST() {
  const session = await getCandidateSession();
  if (!session || session.candidate.status !== "started") return Response.json({ error: "Session not found." }, { status: 401 });
  if (capabilities().avatar !== "hosted") return Response.json({ error: "Hosted avatar is not configured." }, { status: 501 });

  // A few sessions per interview cover reloads and reconnects; more than that is not an interview.
  const [charged] = await session.db
    .update(candidates)
    .set({ avatarSessions: sql`${candidates.avatarSessions} + 1` })
    .where(and(eq(candidates.id, session.candidate.id), lt(candidates.avatarSessions, AVATAR_SESSION_BUDGET)))
    .returning({ id: candidates.id });
  if (!charged) return Response.json({ error: "Avatar session limit reached." }, { status: 429 });

  const auth = { "x-simli-api-key": process.env.HOSTED_AVATAR_API_KEY!.trim() };
  try {
    const [tokenRes, iceRes] = await Promise.all([
      fetch(`${SIMLI_API}/compose/token`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({
          faceId: process.env.HOSTED_AVATAR_ID!.trim(),
          handleSilence: true,
          maxSessionLength: Math.ceil(((session.job.lengthMinutes * session.candidate.timeFactor) / 100 + 10) * 60),
          maxIdleTime: 300,
        }),
      }),
      fetch(`${SIMLI_API}/compose/ice`, { headers: auth, signal: AbortSignal.timeout(8_000) }).catch(() => null),
    ]);
    if (!tokenRes.ok) {
      logError("avatar.token", new Error(`status ${tokenRes.status}`));
      return Response.json({ error: "Avatar session could not be created." }, { status: 502 });
    }
    const { session_token } = (await tokenRes.json()) as { session_token?: unknown };
    if (typeof session_token !== "string" || !session_token) return Response.json({ error: "Avatar session could not be created." }, { status: 502 });
    const ice = iceRes?.ok ? ((await iceRes.json().catch(() => null)) as unknown) : null;
    const iceServers = Array.isArray(ice) ? ice : [{ urls: ["stun:stun.l.google.com:19302"] }];
    return Response.json({ session_token, iceServers }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logError("avatar.token", error);
    return Response.json({ error: "Avatar session could not be created." }, { status: 502 });
  }
}
