import { cookies } from "next/headers";
import { getCandidateSession } from "@/lib/interview/session";
import { triggerMaintenance } from "@/lib/maintenance-trigger";
import { CANDIDATE_COOKIE } from "@/lib/invite";

const WINDOW_MS = 10_000;
const MAX_PER_WINDOW = 10;
const MAX_TRACKED = 5_000;
const seen = new Map<string, { count: number; resetAt: number }>();

/** In-memory fixed-window limit per session key; expired windows are swept once the map grows past MAX_TRACKED. */
function withinHeartbeatRate(key: string, now = Date.now()): boolean {
  if (seen.size > MAX_TRACKED) for (const [k, v] of seen) if (v.resetAt <= now) seen.delete(k);
  const entry = seen.get(key);
  if (!entry || entry.resetAt <= now) {
    seen.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_PER_WINDOW;
}

export async function POST() {
  const cookie = (await cookies()).get(CANDIDATE_COOKIE)?.value;
  if (!cookie) return Response.json({ error: "Session not found." }, { status: 401 });
  if (!withinHeartbeatRate(cookie.slice(0, 96))) return Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "10" } });
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  triggerMaintenance("candidate");
  return Response.json({ status: session.candidate.status }, { headers: { "Cache-Control": "no-store" } });
}
