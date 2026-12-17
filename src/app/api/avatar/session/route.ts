import { and, eq, lt, sql } from "drizzle-orm";
import { candidates } from "@/lib/db/schema";
import { AVATAR_SESSION_BUDGET, capabilities } from "@/lib/env";
import { allowedMinutes, getCandidateSession } from "@/lib/interview/session";
import { logError } from "@/lib/log";

const SIMLI_API = "https://api.simli.ai";
const FALLBACK_ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302"] }];

const notCreated = () => Response.json({ error: "Avatar session could not be created." }, { status: 502 });

/** Starts a hosted Simli avatar session and returns its short-lived token and the ICE servers for the peer connection. */
export async function POST() {
  const session = await getCandidateSession();
  if (!session || session.candidate.status !== "started") return Response.json({ error: "Session not found." }, { status: 401 });
  if (capabilities().avatar !== "hosted") return Response.json({ error: "Hosted avatar is not configured." }, { status: 501 });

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
          maxSessionLength: Math.ceil((allowedMinutes(session.job, session.candidate) + 10) * 60),
          maxIdleTime: 300,
        }),
      }),
      fetch(`${SIMLI_API}/compose/ice`, { headers: auth, signal: AbortSignal.timeout(8_000) }).catch(() => null),
    ]);
    if (!tokenRes.ok) {
      logError("avatar.token", new Error(`status ${tokenRes.status}`));
      return notCreated();
    }
    const { session_token } = (await tokenRes.json()) as { session_token?: unknown };
    if (typeof session_token !== "string" || !session_token) return notCreated();
    const ice = iceRes?.ok ? ((await iceRes.json().catch(() => null)) as unknown) : null;
    const iceServers = Array.isArray(ice) ? ice : FALLBACK_ICE_SERVERS;
    return Response.json({ session_token, iceServers }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logError("avatar.token", error);
    return notCreated();
  }
}
