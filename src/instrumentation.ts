// Runs once when a server process starts. A long-running Node server keeps the
// timer; on Vercel there is no timer, and POST /api/cron/maintenance runs on a
// schedule instead, besides the runs from traffic (see README).
const INTERVAL_MS = 60 * 1000;

const line = (level: string, scope: string, message: string) => console.error(JSON.stringify({ level, scope, message, at: new Date().toISOString() }));

/** Configuration problems are reported at start-up, not by the first person to hit them. */
function checkEnvironment() {
  const has = (name: string) => Boolean(process.env[name]?.trim());
  const problems: string[] = [];
  for (const name of ["RECRUITER_EMAIL", "RECRUITER_PASSWORD_HASH", "SESSION_SECRET"]) if (!has(name)) problems.push(`${name} is not set`);
  if (has("SESSION_SECRET") && process.env.SESSION_SECRET!.trim().length < 32) problems.push("SESSION_SECRET is shorter than 32 characters");
  if (process.env.NODE_ENV === "production") {
    if (!has("APP_URL")) problems.push("APP_URL is not set; invite links cannot be created");
    const model = has("ANTHROPIC_API_KEY") || has("ANTHROPIC_AUTH_TOKEN") || has("ANTHROPIC_PROFILE") || has("AI_GATEWAY_API_KEY") || has("VERCEL_OIDC_TOKEN");
    if (!model && process.env.ALLOW_DEMO_MODE !== "true") problems.push("no AI model key is set; interviews are switched off");
    if (!has("TRUSTED_PROXY_HOPS")) problems.push("TRUSTED_PROXY_HOPS is not set; rate limits cannot tell clients apart, so 30 wrong passwords in 10 minutes will lock sign-in for everyone");
  }
  for (const p of problems) line("error", "config", p);
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("@/lib/log")).installLogScrubber();
  const holder = globalThis as unknown as { __interviewerMaintenance?: ReturnType<typeof setInterval> };
  if (holder.__interviewerMaintenance) return;
  checkEnvironment();
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const [{ getDb }, { runMaintenance }] = await Promise.all([import("@/lib/db"), import("@/lib/maintenance")]);
      await runMaintenance(await getDb());
    } catch {
      line("error", "maintenance.timer", "run failed");
    } finally {
      running = false;
    }
  };
  // A process that died mid-turn leaves its turn locks behind. With a local
  // database file there is only this process, so they are cleared at once and
  // candidates can carry on straight away instead of waiting for the locks to expire.
  const url = process.env.DATABASE_URL?.trim() || process.env.TURSO_DATABASE_URL?.trim() || "file:./data/interviewer.db";
  if (url.startsWith("file:")) {
    try {
      const [{ getDb }, { candidates }, { isNotNull }] = await Promise.all([import("@/lib/db"), import("@/lib/db/schema"), import("drizzle-orm")]);
      await (await getDb()).update(candidates).set({ turnStartedAt: null }).where(isNotNull(candidates.turnStartedAt));
    } catch {
      line("error", "startup.locks", "could not clear turn locks");
    }
  }
  // Not on Vercel: an instance is frozen between requests, so a timer's run stops mid-way (a query left hanging, ffmpeg
  // killed mid-piece) and logs "Failed query" or "run failed". There, maintenance runs inside requests instead: from
  // traffic (lib/maintenance-trigger.ts) and from the daily cron.
  if (process.env.VERCEL === "1") return;
  holder.__interviewerMaintenance = setInterval(run, INTERVAL_MS);
  holder.__interviewerMaintenance.unref?.();
  // Soon after start: picks up scorecards and closures a previous process left unfinished.
  setTimeout(run, 5_000).unref?.();
}
