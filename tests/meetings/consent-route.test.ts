import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
// The page sends, and the route stores, the effective version (constant + hash of the processor list).
import { effectiveMeetingNoticeVersion } from "@/lib/processors";

let db: Db;
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => db }));
const { POST } = await import("@/app/api/meeting/consent/route");

const now = new Date();
beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-consent-"));
  db = await openDb(`file:${path.join(dir, "test.db")}`);
  const job = { title: "Finance Lead", description: "Billing.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: now, updatedAt: now });
});

const invite = (kind: "meeting" | "ai" = "meeting") =>
  createInvite(db, { jobId: "job1", name: "Sam", email: "sam@example.com", ttlDays: 7, now, ...(kind === "meeting" ? { meeting: { provider: "lark" as const, ref: "https://x.larksuite.com/j/1", at: now } } : {}) });
const post = (token: string, choice: "agree" | "decline", noticeVersion = effectiveMeetingNoticeVersion()) =>
  POST(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, choice, noticeVersion }) }));
const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;

describe("POST /api/meeting/consent", () => {
  it("records agreement with the notice version, and refuses an old notice", async () => {
    const { candidate, token } = await invite();
    expect((await post(token, "agree", "meeting-old")).status).toBe(409);
    const r = await post(token, "agree");
    expect(r.status).toBe(200);
    const c = await row(candidate.id);
    expect(c.consentAt).not.toBeNull();
    expect(c.noticeVersion).toBe(effectiveMeetingNoticeVersion());
  });

  it("records a decline before any import and keeps the candidate", async () => {
    const { candidate, token } = await invite();
    await post(token, "agree");
    const r = await post(token, "decline");
    expect(await r.json()).toMatchObject({ state: "declined" });
    const c = await row(candidate.id);
    expect(c.consentAt).toBeNull();
    expect(c.consentDeclinedAt).not.toBeNull();
    expect(c.deletedAt).toBeNull();
  });

  it("deletes everything when the candidate withdraws after an import", async () => {
    const { candidate, token } = await invite();
    await post(token, "agree");
    await db.update(candidates).set({ transcriptImportedAt: now }).where(eq(candidates.id, candidate.id));
    await db.insert(turns).values({ candidateId: candidate.id, seq: 1, roundId: "meeting", role: "candidate", text: "secret answer", tMs: 0, source: "voice" });
    const r = await post(token, "decline");
    expect(await r.json()).toMatchObject({ state: "deleted" });
    expect((await row(candidate.id)).deletedAt).not.toBeNull();
    expect(await db.select().from(turns).where(eq(turns.candidateId, candidate.id))).toHaveLength(0);
  });

  it("lets a candidate withdraw after the link expired, but not newly agree", async () => {
    const { candidate, token } = await invite();
    await post(token, "agree");
    await db.update(candidates).set({ tokenExpiresAt: new Date(now.getTime() - 1000) }).where(eq(candidates.id, candidate.id));
    expect((await post(token, "agree")).status).toBe(410);
    expect((await post(token, "decline")).status).toBe(200);
    expect((await row(candidate.id)).consentDeclinedAt).not.toBeNull();
  });

  it("refuses an AI interview link", async () => {
    const { token } = await invite("ai");
    expect((await post(token, "agree")).status).toBe(410);
  });
});
