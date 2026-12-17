import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { applications, candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { generateToken, hashToken } from "@/lib/invite";
import { tempDbFile } from "../helpers/app-db";
import { saltHash } from "../helpers/password";

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
export const H = 3_600_000;

/** Points getDb at a fresh database file holding the published job "job1", with a bootstrap recruiter and demo mode, and returns it. */
export async function openLinksDb() {
  process.env.DATABASE_URL = `file:${tempDbFile("stages-links")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  const db = await getDb();
  const input = { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  return db;
}

export async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}

export type Variant = "open" | "early" | "closed_window" | "confirming" | "pred_held" | "cancelled" | "app_rejected" | "deleted" | "token_expired" | "consumed" | "busy";
export const VARIANTS: Variant[] = ["open", "early", "closed_window", "confirming", "pred_held", "cancelled", "app_rejected", "deleted", "token_expired", "consumed", "busy"];

let seq = 0;
/** Stage 2 of a scheduled two-stage (three with "busy") application, in the given situation. Returns its token and id. */
export async function seed(db: Db, variant: Variant, kind: "ai" | "meeting" = "ai") {
  const n = ++seq;
  const now = Date.now();
  const appId = `app${n}`;
  const token = generateToken();
  const token0 = generateToken();
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "scheduled", status: variant === "app_rejected" ? "rejected" : "active", createdAt: new Date(now - 24 * H) });
  const base = { jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, applicationId: appId, createdAt: new Date(now - 24 * H) };
  const proceeded = variant !== "confirming" && variant !== "pred_held";
  await db.insert(candidates).values({
    ...base, id: `s0_${n}`, stageIndex: 0, stageId: "screen", tokenHash: hashToken(token0), tokenExpiresAt: new Date(now + 24 * H), tokenConsumedAt: new Date(now - 20 * H), status: "completed", completedAt: new Date(now - 19 * H),
    decision: variant === "pred_held" ? "hold" : proceeded ? "proceed" : null, decisionAt: proceeded ? new Date(now - 18 * H) : null, sessionHash: hashToken("k0"),
  });
  const window = variant === "early" ? [now + H, now + 2 * H] : variant === "closed_window" ? [now - 2 * H, now - 60_000] : [now - H, now + H];
  await db.insert(candidates).values({
    ...base, id: `s1_${n}`, stageIndex: 1, stageId: "deep", kind, meetingProvider: kind === "meeting" ? "zoom" : null,
    tokenHash: hashToken(token), tokenExpiresAt: new Date(variant === "token_expired" ? now - 1000 : now + 48 * H),
    openAt: new Date(window[0]!), closeAt: new Date(window[1]!),
    cancelledAt: variant === "cancelled" ? new Date(now - 1000) : null, deletedAt: variant === "deleted" ? new Date(now - 1000) : null,
    status: variant === "consumed" ? "started" : "invited", tokenConsumedAt: variant === "consumed" ? new Date(now - 5000) : null,
  });
  if (variant === "busy") {
    await db.insert(candidates).values({ ...base, id: `s2_${n}`, stageIndex: 2, stageId: "final", tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(now + 48 * H), status: "started", sessionHash: hashToken("k2") });
  }
  return { token, id: `s1_${n}`, appId };
}
