import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.map.has(name) ? { name, value: jar.map.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.map.set(name, value),
    delete: (name: string) => void jar.map.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));

import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs } from "@/lib/db/schema";
import { NOTICE_VERSION, STAGES_NOTICE_REV } from "@/lib/env";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite, generateToken } from "@/lib/invite";
import { importBlocked, MEETING_NOTICE_VERSION } from "@/lib/meetings/import";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion } from "@/lib/processors";
import { noticeVersionFor } from "@/lib/stages/notice";
import { stagePresets } from "@/lib/stages/presets";

let db: Db;
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => db }));
const { POST: startPost } = await import("@/app/api/interview/start/route");
const { POST: consentPost } = await import("@/app/api/meeting/consent/route");

const now = new Date();
const jobRow = { title: "Finance Lead", description: "Billing.", seniority: "Senior", lengthMinutes: 45 };
const guide = templateGuide(jobRow);
const plan = stagePresets(guide).find((p) => p.id === "two")!.stages;

process.env.ALLOW_DEMO_MODE = "true";

beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-stages-notice-")), "t.db")}`);
  await db.insert(jobs).values({ id: "job1", ...jobRow, language: "en-US", status: "published", guide, createdAt: now, updatedAt: now });
});

let n = 0;
/** One session row of an application with `stageCount` stages (1 = single-stage), stage 0 unless said otherwise. */
async function session(opts: { stageCount: number; kind?: "ai" | "meeting"; withApplication?: boolean }) {
  n += 1;
  const appId = `app-${n}`;
  const withApp = opts.withApplication ?? true;
  if (withApp) {
    await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.stageCount > 1 ? "gated" : "combined", stages: opts.stageCount > 1 ? plan.slice(0, opts.stageCount) : null, status: "active", createdAt: now });
  }
  const { candidate, token } = await createInvite(db, {
    jobId: "job1",
    name: "Sam",
    email: `sam${n}@example.com`,
    ttlDays: 7,
    now,
    ...(opts.kind === "meeting" ? { meeting: { provider: "lark" as const, ref: "https://x.larksuite.com/j/1", at: now } } : {}),
  });
  if (withApp) await db.update(candidates).set({ applicationId: appId, stageIndex: 0, stageId: plan[0]!.id }).where(eq(candidates.id, candidate.id));
  const [fresh] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
  return { candidate: fresh!, token };
}
const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;

const startReq = (token: string, noticeVersion: string) =>
  startPost(new Request("http://localhost/api/interview/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, consent: true, mode: "voice", noticeVersion }) }));
const consentReq = (token: string, noticeVersion: string) =>
  consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, choice: "agree", noticeVersion }) }));

describe("STAGES_NOTICE_REV", () => {
  it("is an integer constant that starts at 1", () => {
    expect(Number.isInteger(STAGES_NOTICE_REV)).toBe(true);
    expect(STAGES_NOTICE_REV).toBe(4);
  });
});

describe("noticeVersionFor", () => {
  it("returns today's value, byte for byte, for single-stage, combined and legacy sessions", async () => {
    const legacy = await session({ stageCount: 1, withApplication: false });
    const single = await session({ stageCount: 1 });
    const legacyMeeting = await session({ stageCount: 1, kind: "meeting", withApplication: false });
    const singleMeeting = await session({ stageCount: 1, kind: "meeting" });
    expect(await noticeVersionFor(db, legacy.candidate)).toBe(effectiveNoticeVersion());
    expect(await noticeVersionFor(db, single.candidate)).toBe(effectiveNoticeVersion());
    expect(await noticeVersionFor(db, legacyMeeting.candidate)).toBe(effectiveMeetingNoticeVersion());
    expect(await noticeVersionFor(db, singleMeeting.candidate)).toBe(effectiveMeetingNoticeVersion());
    expect(effectiveNoticeVersion().startsWith(NOTICE_VERSION)).toBe(true);
    expect(effectiveMeetingNoticeVersion().startsWith(MEETING_NOTICE_VERSION)).toBe(true);
    expect(await noticeVersionFor(db, single.candidate)).not.toContain("#stages");
  });

  it("adds #stages.<REV> to the effective version for a session whose application has more than one stage", async () => {
    const ai = await session({ stageCount: 2 });
    const meeting = await session({ stageCount: 2, kind: "meeting" });
    expect(await noticeVersionFor(db, ai.candidate)).toBe(`${effectiveNoticeVersion()}#stages.${STAGES_NOTICE_REV}`);
    expect(await noticeVersionFor(db, meeting.candidate)).toBe(`${effectiveMeetingNoticeVersion()}#stages.${STAGES_NOTICE_REV}`);
  });

  it("does not treat a stage plan with a single entry as multi-stage", async () => {
    n += 1;
    await db.insert(applications).values({ id: `app-${n}`, jobId: "job1", mode: "gated", stages: plan.slice(0, 1), status: "active", createdAt: now });
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Lee", email: "lee@example.com", ttlDays: 7, now });
    await db.update(candidates).set({ applicationId: `app-${n}` }).where(eq(candidates.id, candidate.id));
    expect(await noticeVersionFor(db, await row(candidate.id))).toBe(effectiveNoticeVersion());
  });
});

describe("POST /api/interview/start with stages", () => {
  it("stores the consent under the stage version", async () => {
    const { candidate, token } = await session({ stageCount: 2 });
    const stageVersion = `${effectiveNoticeVersion()}#stages.${STAGES_NOTICE_REV}`;
    const r = await startReq(token, stageVersion);
    expect(r.status).toBe(200);
    expect((await row(candidate.id)).noticeVersion).toBe(stageVersion);
  });

  it("refuses the single-stage version on a multi-stage link (409) and leaves the link unused", async () => {
    const { candidate, token } = await session({ stageCount: 2 });
    const r = await startReq(token, effectiveNoticeVersion());
    expect(r.status).toBe(409);
    const c = await row(candidate.id);
    expect(c.tokenConsumedAt).toBeNull();
    expect(c.consentAt).toBeNull();
  });

  it("refuses the multi-stage version on a single-stage link (409)", async () => {
    const single = await session({ stageCount: 1 });
    const legacy = await session({ stageCount: 1, withApplication: false });
    for (const s of [single, legacy]) {
      const r = await startReq(s.token, `${effectiveNoticeVersion()}#stages.${STAGES_NOTICE_REV}`);
      expect(r.status).toBe(409);
      expect((await row(s.candidate.id)).tokenConsumedAt).toBeNull();
    }
  });

  it("keeps a single-stage start exactly as before and stores today's value", async () => {
    const { candidate, token } = await session({ stageCount: 1 });
    expect((await startReq(token, effectiveNoticeVersion())).status).toBe(200);
    expect((await row(candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());
  });

  it("refuses a bare constant exactly as today (ACCEPT_BARE_NOTICE_VERSION stays false)", async () => {
    const { token } = await session({ stageCount: 1 });
    expect((await startReq(token, NOTICE_VERSION)).status).toBe(409);
  });

  it("answers an unknown token as before (410), not with a notice error", async () => {
    const r = await startReq(generateToken(), effectiveNoticeVersion());
    expect(r.status).toBe(410);
  });
});

describe("POST /api/meeting/consent with stages", () => {
  it("stores the consent under the meeting stage version", async () => {
    const { candidate, token } = await session({ stageCount: 2, kind: "meeting" });
    const stageVersion = `${effectiveMeetingNoticeVersion()}#stages.${STAGES_NOTICE_REV}`;
    expect((await consentReq(token, stageVersion)).status).toBe(200);
    expect((await row(candidate.id)).noticeVersion).toBe(stageVersion);
  });

  it("refuses the single-stage version on a multi-stage link, and the multi-stage version on a single-stage link", async () => {
    const multi = await session({ stageCount: 2, kind: "meeting" });
    expect((await consentReq(multi.token, effectiveMeetingNoticeVersion())).status).toBe(409);
    expect((await row(multi.candidate.id)).consentAt).toBeNull();
    const single = await session({ stageCount: 1, kind: "meeting" });
    expect((await consentReq(single.token, `${effectiveMeetingNoticeVersion()}#stages.${STAGES_NOTICE_REV}`)).status).toBe(409);
    expect((await row(single.candidate.id)).consentAt).toBeNull();
    expect((await consentReq(single.token, effectiveMeetingNoticeVersion())).status).toBe(200);
  });
});

describe("importBlocked compares against the server-computed version", () => {
  const enabled = ["lark" as const];
  it("accepts a stage session that agreed under the stage version, refuses the other variant", async () => {
    const { candidate } = await session({ stageCount: 2, kind: "meeting" });
    const expected = await noticeVersionFor(db, candidate);
    const agreed = { ...candidate, consentAt: now, noticeVersion: expected };
    expect(importBlocked(agreed, enabled, expected)).toBeNull();
    expect(importBlocked({ ...agreed, noticeVersion: effectiveMeetingNoticeVersion() }, enabled, expected)).toMatch(/notice changed/);
  });

  it("still refuses a stage version stored on a single-stage session, and keeps today's behaviour with no third argument", async () => {
    const { candidate } = await session({ stageCount: 1, kind: "meeting" });
    const stage = `${effectiveMeetingNoticeVersion()}#stages.${STAGES_NOTICE_REV}`;
    const expected = await noticeVersionFor(db, candidate);
    expect(importBlocked({ ...candidate, consentAt: now, noticeVersion: stage }, enabled, expected)).toMatch(/notice changed/);
    expect(importBlocked({ ...candidate, consentAt: now, noticeVersion: effectiveMeetingNoticeVersion() }, enabled)).toBeNull();
  });
});
