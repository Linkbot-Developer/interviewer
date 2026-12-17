import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, getTableColumns } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { audit, candidatePseudonym } from "@/lib/audit";
import { openDb, type Db } from "@/lib/db";
import { auditLog, calendarEvents, candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite, consumeInvite } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { processors } from "@/lib/processors";
import { CANDIDATE_COLUMNS } from "@/lib/retention-columns";
import { deleteCandidateData } from "@/lib/retention";

const SECRET = "p2-erasure-test-secret-0123456789abcdef";
const t0 = new Date("2026-12-14T09:00:00Z");
let db: Db;

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-p2-erasure-"));
  db = await openDb(`file:${path.join(dir, "test.db")}`);
  const job = { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: t0, updatedAt: t0 });
});

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const reload = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const auditFor = (id: string) => db.select().from(auditLog).where(eq(auditLog.candidateId, id));

/** A candidate with every personal and adjustment-revealing field filled in. */
async function fullCandidate(name: string) {
  const { candidate, token } = await createInvite(db, { jobId: "job1", name, email: `${name.toLowerCase().replace(/\s/g, ".")}@example.com`, ttlDays: 7, now: t0, timeFactor: 150 });
  await consumeInvite(db, token, { state: initialState(), now: t0, noticeVersion: "2026-12-13" });
  await db
    .update(candidates)
    .set({
      // Retired typed answers: an interview from before then can still hold both.
      allowText: true,
      mode: "text",
      status: "completed",
      completedAt: t0,
      endedReason: "finished",
      adjustmentRequestedAt: t0,
      consentDeclinedAt: t0,
      decision: "hold",
      decisionAt: t0,
      decisionBy: "recruiter@example.com",
      note: "needs a quiet room",
      reviewerScores: { a: 3 },
      purgeAfter: t0,
      pausedMs: 5000,
      reopenedCount: 2,
      reportStatus: "ready",
      reportError: "x",
      reportAttempts: 3,
      reportRequestedAt: t0,
      ttsChars: 10,
      sttCalls: 4,
      avatarSessions: 1,
      lastSeenAt: t0,
      turnStartedAt: t0,
      transcriptImportedAt: t0,
      meetingRef: "https://meet.example.com/abc",
      transcriptRef: "abc",
      meetingAt: t0,
      transcriptSource: "file",
    })
    .where(eq(candidates.id, candidate.id));
  return candidate;
}

describe("complete deletion", () => {
  it("classifies every column of candidates (guard: a new column fails here until classified)", () => {
    const columns = Object.keys(getTableColumns(candidates));
    const unclassified = (names: string[]) => names.filter((n) => !(n in CANDIDATE_COLUMNS));
    expect(unclassified(columns)).toEqual([]);
    // Shows the guard bites: the same check on a table that gained a column.
    expect(unclassified([...columns, "healthNote"])).toEqual(["healthNote"]);
    // And nothing is classified that no longer exists.
    expect(Object.keys(CANDIDATE_COLUMNS).filter((n) => !columns.includes(n))).toEqual([]);
  });

  it("gives every kept column a written reason", () => {
    for (const [name, c] of Object.entries(CANDIDATE_COLUMNS)) {
      if (c.treatment === "kept") expect(c.reason.length, name).toBeGreaterThan(10);
    }
  });

  it("clears or replaces every column that is not classified as kept", async () => {
    const before = await fullCandidate("Zed Quillfeather");
    expect(before.timeFactor).toBe(150);
    expect(await deleteCandidateData(db, before.id, "recruiter", "deleted by recruiter", false)).toBe(true);
    const after = await reload(before.id);
    const columns = getTableColumns(candidates);
    for (const [name, c] of Object.entries(CANDIDATE_COLUMNS)) {
      const value = (after as Record<string, unknown>)[name];
      if (c.treatment === "cleared") {
        const col = columns[name as keyof typeof columns]!;
        expect(value, name).toEqual(col.hasDefault ? col.default : null);
      }
    }
    // The adjustment-revealing fields in particular.
    expect([after.timeFactor, after.allowText, after.adjustmentRequestedAt, after.mode]).toEqual([100, false, null, null]);
    expect([after.consentAt, after.consentDeclinedAt, after.noticeVersion]).toEqual([null, null, null]);
    // The decision record is kept (classified so, with a reason); erasure does not write decision fields.
    expect([after.decision, after.decisionAt, after.decisionBy]).toEqual(["hold", t0, "recruiter@example.com"]);
    expect([after.name, after.email]).toEqual(["Deleted candidate", "deleted@invalid"]);
    expect(after.deletedAt).not.toBeNull();
    expect(after.id).toBe(before.id);
    expect(after.jobId).toBe("job1");
  });

  it("keeps the tombstone usable: the old link no longer resolves", async () => {
    const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Link Person", email: "link@example.com", ttlDays: 7, now: t0 });
    await deleteCandidateData(db, candidate.id, "recruiter", "deleted by recruiter", false);
    expect(await consumeInvite(db, token, { state: initialState(), now: t0 })).toMatchObject({ ok: false });
  });
});

describe("audit trail at erasure", () => {
  it("replaces the candidate id with a keyed pseudonym, drops detail and neutralises adjustment actions", async () => {
    const a = await fullCandidate("Audit Alpha");
    const b = await fullCandidate("Audit Bravo");
    for (const c of [a, b]) {
      await audit(db, { actor: "candidate", action: "adjustment_requested", candidateId: c.id, jobId: "job1", detail: "asked to answer by typing" });
      await audit(db, { actor: "recruiter@example.com", action: "typed_answers_allowed", candidateId: c.id, jobId: "job1", detail: "allowed typed answers" });
      await audit(db, { actor: "recruiter@example.com", action: "typed_answers_disallowed", candidateId: c.id, jobId: "job1", detail: null });
      await audit(db, { actor: "recruiter@example.com", action: "candidate_viewed", candidateId: c.id, jobId: "job1", detail: "opened the report" });
    }
    const bBefore = await auditFor(b.id);

    await deleteCandidateData(db, a.id, "recruiter@example.com", "deleted by recruiter", false);

    const pseudonym = candidatePseudonym(a.id);
    expect(await auditFor(a.id)).toEqual([]);
    const rows = await auditFor(pseudonym);
    expect(rows.map((r) => r.action).sort()).toEqual(["candidate_data_deleted", "candidate_request", "candidate_request", "candidate_request", "candidate_viewed"].sort());
    // Everything but the deletion row has lost its free text; the deletion row keeps only the fixed reason.
    for (const r of rows) expect(r.detail, r.action).toBe(r.action === "candidate_data_deleted" ? "deleted by recruiter" : null);
    // Nothing in the table reveals the plain id for A.
    const dump = JSON.stringify(await db.select().from(auditLog));
    expect(dump).not.toContain(a.id);
    // The other candidate's rows are untouched, byte for byte.
    expect(await auditFor(b.id)).toEqual(bBefore);
  });

  it("derives a stable pseudonym from SESSION_SECRET that does not contain the id and changes with the key", () => {
    const p = candidatePseudonym("abc123");
    expect(candidatePseudonym("abc123")).toBe(p);
    expect(candidatePseudonym("abc124")).not.toBe(p);
    expect(p).not.toContain("abc123");
    vi.stubEnv("SESSION_SECRET", `${SECRET}-rotated`);
    expect(candidatePseudonym("abc123")).not.toBe(p);
  });

  it("uses a derived key, not the session secret itself (purpose label)", async () => {
    const { createHmac } = await import("node:crypto");
    const naive = createHmac("sha256", SECRET).update("abc123").digest("base64url");
    expect(candidatePseudonym("abc123")).not.toContain(naive.slice(0, 16));
  });

  it("without a usable secret still hides the id, and stays stable within the process", () => {
    vi.stubEnv("SESSION_SECRET", "");
    const p = candidatePseudonym("abc123");
    expect(p).not.toContain("abc123");
    expect(candidatePseudonym("abc123")).toBe(p);
  });

  it("also rewrites rows written during the deletion itself (calendar cancellation failures)", async () => {
    const c = await fullCandidate("Audit Calendar");
    await db.insert(calendarEvents).values({ id: "ev1", candidateId: c.id, provider: "google", eventId: "e1", calendarId: "cal", startsAt: t0, endsAt: t0, timeZone: "UTC", createdAt: t0 });
    await deleteCandidateData(db, c.id, "recruiter@example.com", "deleted by recruiter", false);
    expect(await auditFor(c.id)).toEqual([]);
    const rows = await auditFor(candidatePseudonym(c.id));
    expect(rows.some((r) => r.action === "calendar_invite_failed")).toBe(true);
    for (const r of rows) if (r.action !== "candidate_data_deleted") expect(r.detail).toBeNull();
  });

  it("does not change how audit rows are written during normal operation", async () => {
    const c = await fullCandidate("Audit Normal");
    await audit(db, { actor: "candidate", action: "adjustment_requested", candidateId: c.id, jobId: "job1", detail: "asked to answer by typing" });
    const [row] = await auditFor(c.id);
    expect(row).toMatchObject({ action: "adjustment_requested", candidateId: c.id, detail: "asked to answer by typing" });
  });
});

describe("candidate notice processors", () => {
  const blank = ["DATABASE_URL", "TURSO_DATABASE_URL", "LARK_APP_ID", "LARK_APP_SECRET", "GOOGLE_SERVICE_ACCOUNT_EMAIL", "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "CALENDAR_ORGANIZER_EMAIL", "RECRUITER_EMAIL"];
  beforeEach(() => {
    for (const name of blank) vi.stubEnv(name, "");
  });
  const names = () => processors().map((p) => p.name);

  it("always lists the hosting provider, and no database or calendar provider by default", () => {
    expect(names().some((n) => /^Vercel/.test(n))).toBe(true);
    expect(names().some((n) => /Turso/.test(n))).toBe(false);
    expect(names().some((n) => /Lark|Google Calendar|Outlook|Microsoft/.test(n) && !/browser/i.test(n))).toBe(false);
    expect(processors().find((p) => /^Vercel/.test(p.name))?.when).toBe("always");
  });

  it("lists Turso only when a remote database is configured, from either variable", () => {
    vi.stubEnv("DATABASE_URL", "file:./data/x.db");
    expect(names().some((n) => /Turso/.test(n))).toBe(false);
    vi.stubEnv("DATABASE_URL", "libsql://example-db.turso.io");
    const turso = processors().find((p) => /Turso/.test(p.name));
    expect(turso?.when).toBe("always");
    expect(turso?.receives).toMatch(/transcript/);
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("TURSO_DATABASE_URL", "libsql://other.turso.io");
    expect(names().some((n) => /Turso/.test(n))).toBe(true);
  });

  it("never prints the database address", () => {
    vi.stubEnv("DATABASE_URL", "libsql://very-secret-name-db.turso.io");
    expect(JSON.stringify(processors())).not.toContain("very-secret-name");
  });

  it("lists each calendar provider that is fully configured, with what it receives", () => {
    vi.stubEnv("CALENDAR_ORGANIZER_EMAIL", "hr@example.com");
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "svc@example.iam.gserviceaccount.com");
    expect(names().some((n) => /Google Calendar/.test(n))).toBe(false); // key still missing
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "not-a-real-key");
    const google = processors().find((p) => /Google Calendar/.test(p.name));
    expect(google?.receives).toBe("your name, email address and interview link, to send you the interview invitation");
    expect(names().some((n) => /Lark/.test(n))).toBe(false);
    vi.stubEnv("LARK_APP_ID", "x");
    vi.stubEnv("LARK_APP_SECRET", "y");
    expect(names().some((n) => /Lark/.test(n))).toBe(true);
    vi.stubEnv("MS_TENANT_ID", "t");
    vi.stubEnv("MS_CLIENT_ID", "c");
    vi.stubEnv("MS_CLIENT_SECRET", "s");
    expect(names().some((n) => /Outlook|Microsoft/.test(n))).toBe(true);
  });

  it("needs an organizer mailbox before it names a calendar provider", () => {
    vi.stubEnv("LARK_APP_ID", "x");
    vi.stubEnv("LARK_APP_SECRET", "y");
    expect(names().some((n) => /Lark/.test(n))).toBe(false);
  });

  it("describes Vercel as hosting, and as routing model calls only in gateway mode", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_GATEWAY_API_KEY", "");
    vi.stubEnv("VERCEL_OIDC_TOKEN", "");
    const plain = processors().find((p) => /^Vercel/.test(p.name))!;
    expect(plain.name).toBe("Vercel (hosting)");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("AI_GATEWAY_API_KEY", "gw");
    const routed = processors().find((p) => /^Vercel/.test(p.name))!;
    expect(routed.name).toMatch(/routing of AI model calls/);
    expect(routed.receives).toMatch(/AI model/);
  });
});
