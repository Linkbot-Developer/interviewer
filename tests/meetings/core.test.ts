import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { calendarEvents, candidates, settings, turns } from "@/lib/db/schema";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { CALENDARS, invitationText, retryCancellations, sendInvitation } from "@/lib/meetings/calendar";
import { importBlocked, importTranscript } from "@/lib/meetings/import";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import type { MeetingProvider, TranscriptSegment } from "@/lib/meetings/transcript-types";
import { CalendarError } from "@/lib/meetings/types";
import { deleteCandidateData } from "@/lib/retention";
import { candidateRow } from "../helpers/app-db";
import { openMeetingDb } from "./meeting-db";

let db: Db;
const t0 = new Date("2026-03-02T09:00:00Z");
const enabled: MeetingProvider[] = ["lark", "microsoft"];
const segments: TranscriptSegment[] = [
  { speaker: "Rita Recruiter", startMs: 0, text: "Tell me about a project you led." },
  { speaker: "Sam Lee", startMs: 4000, text: "I led the migration of our billing system to a new provider over six months." },
  { speaker: "Rita Recruiter", startMs: 30000, text: "What went wrong?" },
  { speaker: "Sam Lee", startMs: 33000, text: "We underestimated data cleaning, so I added a reconciliation step." },
];

beforeAll(async () => {
  db = await openMeetingDb("meetings", "Billing and reconciliation.", t0);
  await db.update(settings).set({ transcriptProviders: enabled }).where(eq(settings.id, 1));
});

const meetingInvite = () =>
  createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0, meeting: { provider: "lark", ref: "https://x.larksuite.com/minutes/obcn123", at: t0 } });

async function agreedCandidate(id: string) {
  await db.update(candidates).set({ consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion() }).where(eq(candidates.id, id));
  return candidateRow(db, id);
}

const aiInvitation = (link: string) => invitationText({ agencyName: "Acme", jobTitle: "Finance Lead", link, minutes: 30, invite: { kind: "ai" } });

describe("meeting interviews", () => {
  it("are stored as meeting invites and can never start an AI interview", async () => {
    const { candidate, token } = await meetingInvite();
    expect(candidate.kind).toBe("meeting");
    expect(candidate.meetingProvider).toBe("lark");
    const r = await consumeInvite(db, token, { state: initialState(), now: t0 });
    expect(r).toEqual({ ok: false, reason: "not_found" });
  });

  it("block import until the candidate agrees, when declined, when switched off, or after a decision", async () => {
    const { candidate } = await meetingInvite();
    expect(importBlocked(candidate, enabled)).toMatch(/not agreed/);
    expect(importBlocked({ ...candidate, consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion() }, enabled)).toBeNull();
    expect(importBlocked({ ...candidate, consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion() }, ["microsoft"])).toMatch(/switched off/);
    expect(importBlocked({ ...candidate, consentAt: null, consentDeclinedAt: t0 }, enabled)).toMatch(/declined/);
    expect(importBlocked({ ...candidate, consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion(), decision: "hold" }, enabled)).toMatch(/decision/);
    expect(importBlocked({ ...candidate, kind: "ai", consentAt: t0, noticeVersion: effectiveMeetingNoticeVersion() }, enabled)).toMatch(/not a meeting/);
  });

  it("refuse to import without consent and write nothing", async () => {
    const { candidate } = await meetingInvite();
    const r = await importTranscript(db, { candidate, segments, candidateSpeaker: "Sam Lee", source: "file", enabled, actor: "test" });
    expect(r.ok).toBe(false);
    expect(await db.select().from(turns).where(eq(turns.candidateId, candidate.id))).toHaveLength(0);
  });

  it("import with consent: only the chosen speaker is the candidate, and a re-import replaces the transcript", async () => {
    const { candidate } = await meetingInvite();
    const r = await importTranscript(db, { candidate: await agreedCandidate(candidate.id), segments, candidateSpeaker: "Sam Lee", source: "lark", enabled, actor: "test", now: t0 });
    expect(r).toEqual({ ok: true, candidateTurns: 2, interviewerTurns: 2 });
    const rows = await db.select().from(turns).where(eq(turns.candidateId, candidate.id));
    expect(rows.map((t) => t.role)).toEqual(["interviewer", "candidate", "interviewer", "candidate"]);
    expect(rows[0]!.tMs).toBe(0);
    const after = await candidateRow(db, candidate.id);
    expect(after.status).toBe("completed");
    expect(after.endedReason).toBe("transcript_imported");
    expect(after.transcriptSource).toBe("lark");
    expect(after.purgeAfter!.getTime()).toBeGreaterThan(t0.getTime());

    const again = await importTranscript(db, { candidate: after, segments: segments.slice(0, 2), candidateSpeaker: "Sam Lee", source: "file", enabled, actor: "test" });
    expect(again.ok).toBe(true);
    expect(await db.select().from(turns).where(eq(turns.candidateId, candidate.id))).toHaveLength(2);
  });

  it("reject a speaker choice that leaves no candidate or no interviewer words", async () => {
    const { candidate } = await meetingInvite();
    const c = await agreedCandidate(candidate.id);
    expect((await importTranscript(db, { candidate: c, segments, candidateSpeaker: "Nobody", source: "file", enabled, actor: "t" })).ok).toBe(false);
    expect((await importTranscript(db, { candidate: c, segments: segments.filter((s) => s.speaker === "Sam Lee"), candidateSpeaker: "Sam Lee", source: "file", enabled, actor: "t" })).ok).toBe(false);
  });

  it("do not import if consent is declined between the check and the write", async () => {
    const { candidate } = await meetingInvite();
    const stale = await agreedCandidate(candidate.id);
    await db.update(candidates).set({ consentAt: null, consentDeclinedAt: t0 }).where(eq(candidates.id, candidate.id));
    const r = await importTranscript(db, { candidate: stale, segments, candidateSpeaker: "Sam Lee", source: "file", enabled, actor: "t" });
    expect(r.ok).toBe(false);
    expect((await candidateRow(db, candidate.id)).status).toBe("invited");
  });
});

describe("calendar invitations", () => {
  it("carry the link and the AI notice, and the meeting variant asks for consent", () => {
    const ai = invitationText({ agencyName: "Acme", jobTitle: "Finance Lead", link: "https://app/i/tok", minutes: 30, invite: { kind: "ai" } });
    expect(ai.joinUrl).toBe("https://app/i/tok");
    expect(ai.description).toContain("https://app/i/tok");
    expect(ai.description).toMatch(/AI interviewer/);
    expect(ai.description).toMatch(/person at the agency makes every decision/);
    const m = invitationText({ agencyName: "Acme", jobTitle: "Finance Lead", link: "https://app/i/tok", minutes: 30, invite: { kind: "meeting", providerLabel: "Lark Meetings", meetingUrl: "https://vc.larksuite.com/j/1" } });
    expect(m.joinUrl).toBe("https://vc.larksuite.com/j/1");
    expect(m.description).toContain("https://app/i/tok");
    expect(m.description).toMatch(/agree or decline/);
  });

  it("are recorded by id only, failures keep no row, and deletion cancels them", async () => {
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Ana", email: "ana@example.com", ttlDays: 7, now: t0 });
    const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValueOnce({ provider: "lark", eventId: "ev1", calendarId: "cal1" });
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue();
    const when = { start: new Date("2026-03-05T02:00:00Z"), end: new Date("2026-03-05T02:35:00Z"), timeZone: "Asia/Singapore" };
    const text = aiInvitation("https://app/i/secret-token");
    expect(await sendInvitation(db, { provider: "lark", candidate, text, when })).toEqual({ ok: true });
    const rows = await db.select().from(calendarEvents).where(eq(calendarEvents.candidateId, candidate.id));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("secret-token");
    expect(schedule.mock.calls[0]![0].idempotencyKey).toContain(candidate.id);

    schedule.mockRejectedValueOnce(new CalendarError("Lark refused the request.", "lark", 403));
    const failed = await sendInvitation(db, { provider: "lark", candidate, text, when });
    expect(failed.ok).toBe(false);
    expect(await db.select().from(calendarEvents).where(eq(calendarEvents.candidateId, candidate.id))).toHaveLength(1);

    await deleteCandidateData(db, candidate.id, "test", "test", false);
    expect(cancel).toHaveBeenCalledWith({ provider: "lark", eventId: "ev1", calendarId: "cal1" });
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.candidateId, candidate.id));
    expect(row!.cancelledAt).not.toBeNull();
  });

  it("delete the data even when the calendar is down, and retry the cancellation later", async () => {
    const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId: "ev2", calendarId: "cal1" });
    const cancel = vi.spyOn(CALENDARS.lark, "cancel");
    const { candidate } = await meetingInvite();
    const when = { start: new Date("2026-03-06T02:00:00Z"), end: new Date("2026-03-06T02:35:00Z"), timeZone: "UTC" };
    await sendInvitation(db, { provider: "lark", candidate, text: aiInvitation("https://app/i/t"), when });

    cancel.mockRejectedValueOnce(new CalendarError("Lark is unavailable.", "lark", 503));
    await deleteCandidateData(db, candidate.id, "test", "test", false);
    expect((await candidateRow(db, candidate.id)).deletedAt).not.toBeNull();
    const [open] = await db.select().from(calendarEvents).where(eq(calendarEvents.eventId, "ev2"));
    expect(open!.cancelledAt).toBeNull();

    cancel.mockResolvedValueOnce(undefined);
    expect(await retryCancellations(db)).toBeGreaterThanOrEqual(1);
    const [closed] = await db.select().from(calendarEvents).where(eq(calendarEvents.eventId, "ev2"));
    expect(closed!.cancelledAt).not.toBeNull();
    schedule.mockRestore();
    cancel.mockRestore();
  });

  it("withdraw an event that was created but could not be recorded", async () => {
    const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId: "orphan", calendarId: "cal1" });
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const { candidate } = await meetingInvite();
    const when = { start: new Date("2026-03-07T02:00:00Z"), end: new Date("2026-03-07T02:35:00Z"), timeZone: "UTC" };
    const insert = vi.spyOn(db, "insert").mockImplementationOnce(() => {
      throw new Error("db down");
    });
    const r = await sendInvitation(db, { provider: "lark", candidate, text: aiInvitation("https://app/i/t"), when });
    insert.mockRestore();
    expect(r.ok).toBe(false);
    expect(cancel).toHaveBeenCalledWith({ provider: "lark", eventId: "orphan", calendarId: "cal1" });
    schedule.mockRestore();
    cancel.mockRestore();
  });

  it("keep nothing when the candidate withdraws in the middle of an import", async () => {
    const { candidate } = await meetingInvite();
    const fresh = await agreedCandidate(candidate.id);
    const realBatch = db.batch.bind(db);
    const batch = vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
      await deleteCandidateData(db, candidate.id, "candidate", "withdrawn", false);
      return realBatch(queries as never);
    });
    const r = await importTranscript(db, { candidate: fresh, segments, candidateSpeaker: "Sam Lee", source: "file", enabled, actor: "test" });
    batch.mockRestore();
    expect(r.ok).toBe(false);
    expect((await candidateRow(db, candidate.id)).deletedAt).not.toBeNull();
    expect(await db.select().from(turns).where(eq(turns.candidateId, candidate.id))).toHaveLength(0);
  });

  it("refuse an import when the notice changed after the candidate agreed", async () => {
    const { candidate } = await meetingInvite();
    expect(importBlocked({ ...candidate, consentAt: t0, noticeVersion: "meeting-old" }, enabled)).toMatch(/notice changed/);
  });
});
