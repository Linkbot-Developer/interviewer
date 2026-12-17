import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { POST as startPost } from "@/app/api/interview/start/route";
import { auditLog } from "@/lib/db/schema";
import { NOTICE_VERSION } from "@/lib/env";
import { INTEGRITY_LABELS } from "@/lib/integrity";
import { MEETING_NOTICE_VERSION, importBlocked } from "@/lib/meetings/import";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches, effectiveMeetingNoticeVersion, effectiveNoticeVersion, processors } from "@/lib/processors";
import { REPORT_ERRORS } from "@/lib/report/generate";
import { candidateRow } from "../helpers/app-db";
import { db, invite, useOpsWorld } from "./fix1-ops-world";

useOpsWorld();

const meeting = { meeting: { provider: "lark" as const, ref: null, at: null } };
const startBody = (token: string, extra: Record<string, unknown> = {}) =>
  new Request("http://localhost/api/interview/start", { method: "POST", body: JSON.stringify({ token, consent: true, mode: "voice", ...extra }) });
const consentBody = (token: string, noticeVersion: string) =>
  new Request("http://localhost/api/meeting/consent", { method: "POST", body: JSON.stringify({ token, choice: "agree", noticeVersion }) });

describe("copy rows from uiux", () => {
  it("INTEGRITY_LABELS.ai_instruction", () => {
    expect(INTEGRITY_LABELS.ai_instruction).toBe("Answer looks like instructions to the AI");
  });
  it("the assessment failure reasons", () => {
    expect(REPORT_ERRORS.not_configured).toBe("No AI model is connected.");
    expect(REPORT_ERRORS.invalid_output).toBe("The AI model returned an assessment that did not pass the format check.");
  });
  it("the Vercel processor line", () => {
    const vercel = processors().find((p) => p.name.startsWith("Vercel"))!;
    expect(vercel.receives).toContain("everything you send to this site, including your answers and your network address, because it runs the site");
    expect(vercel.receives).not.toContain("while you use it");
  });
  it("the meeting consent 409", async () => {
    const { token } = await invite(meeting);
    const res = await consentPost(consentBody(token, "old"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The notice has changed. Reload this page, read it again, then choose." });
  });
});

describe("M4 critic: the notice version identifies the text", () => {
  const keys = ["ELEVENLABS_API_KEY", "AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "HOSTED_AVATAR_API_KEY", "HOSTED_AVATAR_ID", "AVATAR_PROVIDER"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of keys) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("is the constant, a hash mark and 8 hex characters; the same environment gives the same value", () => {
    const v = effectiveNoticeVersion();
    expect(v).toMatch(new RegExp(`^${NOTICE_VERSION}#[0-9a-f]{8}$`));
    expect(effectiveNoticeVersion()).toBe(v);
    expect(effectiveMeetingNoticeVersion()).toMatch(new RegExp(`^${MEETING_NOTICE_VERSION.replace(/\./g, "\\.")}#[0-9a-f]{8}$`));
    expect(effectiveMeetingNoticeVersion()).toBe(effectiveMeetingNoticeVersion());
  });

  it("changes when a key is turned on, and returns when it is turned off", () => {
    const before = effectiveNoticeVersion();
    const beforeMeeting = effectiveMeetingNoticeVersion();
    process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
    const withModel = effectiveNoticeVersion();
    expect(withModel).not.toBe(before);
    expect(effectiveMeetingNoticeVersion()).not.toBe(beforeMeeting);
    process.env.ELEVENLABS_API_KEY = "el-test-not-real";
    expect(effectiveNoticeVersion()).not.toBe(withModel);
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    expect(effectiveNoticeVersion()).toBe(before);
  });

  it("clientNoticeMatches: the effective value always; the bare constant only while ACCEPT_BARE_NOTICE_VERSION is true", () => {
    const eff = "2026-12-14#abcdef01";
    expect(clientNoticeMatches(eff, eff, "2026-12-14", true)).toBe(true);
    expect(clientNoticeMatches(eff, eff, "2026-12-14", false)).toBe(true);
    expect(clientNoticeMatches("2026-12-14", eff, "2026-12-14", true)).toBe(true);
    expect(clientNoticeMatches("2026-12-14", eff, "2026-12-14", false)).toBe(false);
    expect(clientNoticeMatches("2026-12-14#00000000", eff, "2026-12-14", true)).toBe(false);
    expect(clientNoticeMatches("", eff, "2026-12-14", true)).toBe(false);
    expect(ACCEPT_BARE_NOTICE_VERSION).toBe(false);
  });

  it("the start route stores the effective value, and refuses the bare constant and a stale hash with the 409, consuming nothing", async () => {
    const stale = await invite();
    for (const sent of [`${NOTICE_VERSION}#00000000`, NOTICE_VERSION]) {
      expect((await startPost(startBody(stale.token, { noticeVersion: sent }))).status).toBe(409);
      expect((await candidateRow(db, stale.candidate.id)).tokenConsumedAt).toBeNull();
    }
    expect((await startPost(startBody(stale.token))).status).toBe(400);
    expect((await candidateRow(db, stale.candidate.id)).tokenConsumedAt).toBeNull();
    const { candidate, token } = await invite();
    expect((await startPost(startBody(token, { noticeVersion: effectiveNoticeVersion() }))).status).toBe(200);
    expect((await candidateRow(db, candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());
    const audited = (await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "interview_started"))))[0]!;
    expect(audited.detail).toContain(effectiveNoticeVersion());
  });

  it("the meeting consent route stores the effective value, and refuses the bare constant and a stale hash with the 409", async () => {
    const { candidate, token } = await invite(meeting);
    for (const sent of [MEETING_NOTICE_VERSION, `${MEETING_NOTICE_VERSION}#00000000`]) {
      expect((await consentPost(consentBody(token, sent))).status).toBe(409);
      expect((await candidateRow(db, candidate.id)).consentAt).toBeNull();
    }
    expect((await consentPost(consentBody(token, effectiveMeetingNoticeVersion()))).status).toBe(200);
    expect((await candidateRow(db, candidate.id)).noticeVersion).toBe(effectiveMeetingNoticeVersion());
  });

  it("with ACCEPT_BARE_NOTICE_VERSION true (the transitional setting), both routes also accept the bare constant and still store the effective value", async () => {
    vi.resetModules();
    vi.doMock("@/lib/processors", async (orig) => ({ ...(await orig<typeof import("@/lib/processors")>()), ACCEPT_BARE_NOTICE_VERSION: true }));
    const { POST: lenientStart } = await import("@/app/api/interview/start/route");
    const { POST: lenientConsent } = await import("@/app/api/meeting/consent/route");
    const ai = await invite();
    expect((await lenientStart(startBody(ai.token, { noticeVersion: `${NOTICE_VERSION}#00000000` }))).status).toBe(409);
    expect((await lenientStart(startBody(ai.token, { noticeVersion: NOTICE_VERSION }))).status).toBe(200);
    expect((await candidateRow(db, ai.candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());

    const lark = await invite(meeting);
    expect((await lenientConsent(consentBody(lark.token, `${MEETING_NOTICE_VERSION}#00000000`))).status).toBe(409);
    expect((await lenientConsent(consentBody(lark.token, MEETING_NOTICE_VERSION))).status).toBe(200);
    expect((await candidateRow(db, lark.candidate.id)).noticeVersion).toBe(effectiveMeetingNoticeVersion());
    vi.doUnmock("@/lib/processors");
    vi.resetModules();
  });

  it("an import is refused when the stored version is an old one, with the existing message", async () => {
    const { candidate } = await invite(meeting);
    const agreed = { ...candidate, consentAt: new Date() };
    const notice = "The notice changed since the candidate agreed. Ask them to open their private link and agree to the current wording.";
    expect(importBlocked({ ...agreed, noticeVersion: effectiveMeetingNoticeVersion() }, ["lark"])).toBeNull();
    expect(importBlocked({ ...agreed, noticeVersion: MEETING_NOTICE_VERSION }, ["lark"])).toBe(notice);
    expect(importBlocked({ ...agreed, noticeVersion: "meeting-2026-01-01#abcdef01" }, ["lark"])).toBe(notice);
    const consented = { ...agreed, noticeVersion: effectiveMeetingNoticeVersion() };
    process.env.ELEVENLABS_API_KEY = "el-test-not-real";
    expect(importBlocked(consented, ["lark"])).toBe(notice);
  });
});
