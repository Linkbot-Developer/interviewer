import { cookies } from "next/headers";
import { getCandidateSession } from "@/lib/interview/session";
import { triggerMaintenance } from "@/lib/maintenance-trigger";
import { CANDIDATE_COOKIE } from "@/lib/invite";

// The page sends one heartbeat every 10 seconds. Each one is a database write, so a
// session that sends far more is refused before it reaches the database. Kept in
// memory: it only has to stop one session hammering one process.
const WINDOW_MS = 10_000;
const MAX_PER_WINDOW = 10;
const seen = new Map<string, { count: number; resetAt: number }>();

function allowed(key: string, now = Date.now()): boolean {
  if (seen.size > 5_000) for (const [k, v] of seen) if (v.resetAt <= now) seen.delete(k);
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
  if (!allowed(cookie.slice(0, 96))) return Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "10" } });
  const session = await getCandidateSession(); // refreshes last-seen time
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  triggerMaintenance("candidate");
  return Response.json({ status: session.candidate.status }, { headers: { "Cache-Control": "no-store" } });
}
