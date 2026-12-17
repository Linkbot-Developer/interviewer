import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/db";
import { applications, calendarEvents, candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { completionRate, dailyCounts, loadComingUp, loadJobHealth, loadPipeline, median, parsePeriod, periodWindow } from "@/lib/dashboard/stats";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Local time, because the dashboard's days start at the server's midnight.
const now = new Date(2026, 11, 17, 10, 0, 0);
/** `days` days and `hours` hours before now. */
const ago = (days: number, hours = 0) => new Date(now.getTime() - days * DAY - hours * HOUR);
const ahead = (days: number, hours = 0) => new Date(now.getTime() + days * DAY + hours * HOUR);

async function freshDb(): Promise<Db> {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-dashboard-"));
  return openDb(`file:${path.join(dir, "test.db")}`);
}

async function job(db: Db, id: string, title: string, createdAt: Date, status: "draft" | "published" = "published") {
  const j = { title, description: "A role.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id, ...j, language: "en-US", status, guide: templateGuide(j), createdAt, updatedAt: createdAt });
}

let seq = 0;
/** One interview: invited at `invited`, link good for 7 days unless the row says otherwise. */
async function interview(db: Db, jobId: string, invited: Date, row: Partial<typeof candidates.$inferInsert> = {}): Promise<string> {
  const id = `c${++seq}`;
  await db.insert(candidates).values({ id, jobId, name: `Person ${seq}`, email: `p${seq}@example.com`, tokenHash: `hash-${seq}`, tokenExpiresAt: new Date(invited.getTime() + 7 * DAY), createdAt: invited, ...row });
  return id;
}

describe("the period", () => {
  it("reads 7, 30 and 90 from the address and falls back to 30 for anything else", () => {
    expect([parsePeriod("7"), parsePeriod("90"), parsePeriod(undefined), parsePeriod("14"), parsePeriod("x")]).toEqual([7, 90, 30, 30, 30]);
  });

  it("is the last N days with today included, starting at local midnight, and the N days before it", () => {
    const w = periodWindow(now, 7);
    expect(new Date(w.start)).toEqual(new Date(2026, 11, 11));
    expect(new Date(w.prevStart)).toEqual(new Date(2026, 11, 4));
    expect(w.end).toBe(now.getTime());
  });
});

describe("the small sums", () => {
  it("takes the middle value, or the mean of the two middle ones, and has none for no values", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("counts a completion rate over settled interviews only, and has none while nothing is settled", () => {
    expect(completionRate(3, 1)).toBe(0.75);
    expect(completionRate(0, 0)).toBeNull();
  });

  it("puts each time on its local day and leaves out times outside the window", () => {
    const w = periodWindow(now, 7);
    const days = dailyCounts([ago(0, 1).getTime(), ago(0, 2).getTime(), ago(6).getTime(), ago(9).getTime()], w);
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.count)).toEqual([1, 0, 0, 0, 0, 0, 2]);
    expect(new Date(days[6]!.day)).toEqual(new Date(2026, 11, 17));
  });
});

describe("loadPipeline", () => {
  it("is all zeros with no candidates", async () => {
    const db = await freshDb();
    await job(db, "j1", "Analyst", ago(20));
    const p = await loadPipeline(db, now, 7);
    expect(p.current).toEqual({ invited: 0, finished: 0, lapsed: 0, decisions: 0, timeToFinish: null, timeToDecision: null });
    expect(p.previous).toEqual({ invited: 0, finished: 0, lapsed: 0, decisions: 0, timeToFinish: null, timeToDecision: null });
    expect(p.cohort).toEqual({ invited: 0, started: 0, finished: 0, unfinished: 0, open: 0, decided: 0, movedForward: 0 });
    expect(p.daily.map((d) => d.count)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("counts this period against the one before, and leaves out erased, unsent and replaced interviews", async () => {
    const db = await freshDb();
    await job(db, "j1", "Analyst", ago(40));
    // Finished 2 days after the invite, shortlisted a day after finishing.
    await interview(db, "j1", ago(3), { status: "completed", consentAt: ago(1), startedAt: ago(1), completedAt: ago(1), decision: "shortlist", decisionAt: ago(0) });
    // Finished 12 hours after the invite, waiting for review.
    await interview(db, "j1", ago(2), { status: "completed", consentAt: ago(1, 12), startedAt: ago(1, 12), completedAt: ago(1, 12) });
    // Link ran out unused.
    await interview(db, "j1", ago(5), { tokenExpiresAt: ago(1) });
    // Still open.
    await interview(db, "j1", ago(1));
    // Started three days ago and never heard from again.
    await interview(db, "j1", ago(4), { status: "started", consentAt: ago(3), startedAt: ago(3), lastSeenAt: ago(3) });
    // The application was rejected before this link was used: invited, but neither open nor unfinished.
    await db.insert(applications).values({ id: "app-rejected", jobId: "j1", status: "rejected", createdAt: ago(4) });
    await interview(db, "j1", ago(4), { applicationId: "app-rejected", linkIssuedAt: ago(4), tokenExpiresAt: ago(2) });
    // Not counted: erased, a later stage whose link was never handed out, a replaced link.
    await interview(db, "j1", ago(2), { status: "completed", completedAt: ago(1), decision: "reject", decisionAt: ago(0), deletedAt: ago(0) });
    await db.insert(applications).values({ id: "app-staged", jobId: "j1", mode: "gated", createdAt: ago(2) });
    await interview(db, "j1", ago(2), { applicationId: "app-staged", stageIndex: 1, linkIssuedAt: null });
    await interview(db, "j1", ago(2), { cancelledAt: ago(1) });
    // The period before: invited 10 days ago, finished 9 days ago, rejected 8 days ago.
    await interview(db, "j1", ago(10), { status: "completed", consentAt: ago(9), startedAt: ago(9), completedAt: ago(9), decision: "reject", decisionAt: ago(8) });
    // Invited in the period before; one link ran out in this period, the other in the period before.
    await interview(db, "j1", ago(12), { tokenExpiresAt: ago(5) });
    await interview(db, "j1", ago(13), { tokenExpiresAt: ago(8) });

    const p = await loadPipeline(db, now, 7);
    // Lapsed this period: the link that ran out yesterday, the interview that went quiet (a day after 3 days ago), and
    // the older link that ran out 5 days ago. The rejected application's link is neither.
    expect(p.current).toEqual({ invited: 6, finished: 2, lapsed: 3, decisions: 1, timeToFinish: 1.25 * DAY, timeToDecision: DAY });
    expect(p.previous).toEqual({ invited: 3, finished: 1, lapsed: 1, decisions: 1, timeToFinish: DAY, timeToDecision: DAY });
    expect(p.decisionsBy).toEqual({ shortlist: 1, proceed: 0, hold: 0, reject: 0 });
    expect(p.cohort).toEqual({ invited: 6, started: 3, finished: 2, unfinished: 2, open: 1, decided: 1, movedForward: 1 });
    const perDay = new Map(p.daily.map((d) => [new Date(d.day).getDate(), d.count]));
    expect(perDay.get(ago(1).getDate())).toBe(1);
    expect(perDay.get(ago(1, 12).getDate())).toBe(1);
    expect(p.daily.reduce((s, d) => s + d.count, 0)).toBe(2);
  });

  it("counts a declined meeting as not finished and a consented one waiting for its transcript as open", async () => {
    const db = await freshDb();
    await job(db, "j1", "Analyst", ago(40));
    await interview(db, "j1", ago(3), { kind: "meeting", meetingProvider: "google", consentDeclinedAt: ago(2) });
    await interview(db, "j1", ago(3), { kind: "meeting", meetingProvider: "google", consentAt: ago(2), tokenExpiresAt: ago(1) });
    const p = await loadPipeline(db, now, 7);
    expect(p.cohort).toMatchObject({ invited: 2, started: 1, unfinished: 1, open: 1 });
    expect(p.current.lapsed).toBe(1);
  });
});

describe("loadJobHealth", () => {
  it("lists every job newest first, a job nobody was invited to with zeros", async () => {
    const db = await freshDb();
    await job(db, "old", "Old role", ago(30));
    await job(db, "new", "New role", ago(1), "draft");
    expect(await loadJobHealth(db, now)).toEqual([
      { id: "new", title: "New role", seniority: "Senior", lengthMinutes: 30, published: false, archived: false, invited: 0, started: 0, finished: 0, unfinished: 0, toReview: 0, oldestWaitingAt: null, lastActivityAt: null },
      { id: "old", title: "Old role", seniority: "Senior", lengthMinutes: 30, published: true, archived: false, invited: 0, started: 0, finished: 0, unfinished: 0, toReview: 0, oldestWaitingAt: null, lastActivityAt: null },
    ]);
  });

  it("marks an archived job", async () => {
    const db = await freshDb();
    await job(db, "live", "Live role", ago(30));
    await job(db, "shut", "Closed role", ago(20));
    await db.update(jobs).set({ archivedAt: ago(1) }).where(eq(jobs.id, "shut"));
    const rows = await loadJobHealth(db, now);
    expect(rows.map((r) => [r.id, r.archived])).toEqual([["shut", true], ["live", false]]);
  });

  it("counts each job's interviews, what waits for review and the last thing that happened, without erased candidates", async () => {
    const db = await freshDb();
    await job(db, "a", "Analyst", ago(30));
    await job(db, "b", "Buyer", ago(20));
    await interview(db, "a", ago(9), { status: "completed", startedAt: ago(6), completedAt: ago(6) });
    await interview(db, "a", ago(8), { status: "completed", startedAt: ago(4), completedAt: ago(4) });
    await interview(db, "a", ago(8), { status: "completed", startedAt: ago(5), completedAt: ago(5), endedReason: "connection_lost" });
    await interview(db, "a", ago(9), { status: "completed", startedAt: ago(7), completedAt: ago(7), decision: "hold", decisionAt: ago(3) });
    await interview(db, "a", ago(9), { tokenExpiresAt: ago(2) });
    // Erased: its later dates must not show as activity, and it must not wait for review.
    await interview(db, "a", ago(2), { status: "completed", startedAt: ago(1), completedAt: ago(1), deletedAt: ago(0) });
    await interview(db, "b", ago(12));

    const [b, a] = await loadJobHealth(db, now);
    expect(a).toMatchObject({ id: "a", invited: 5, started: 4, finished: 4, unfinished: 1, toReview: 2, oldestWaitingAt: ago(6).getTime(), lastActivityAt: ago(3).getTime() });
    // Its 7-day link ran out 5 days ago.
    expect(b).toMatchObject({ id: "b", invited: 1, started: 0, finished: 0, unfinished: 1, toReview: 0, oldestWaitingAt: null, lastActivityAt: ago(12).getTime() });
  });
});

describe("loadComingUp", () => {
  it("lists unused links that stop working within 3 days, soonest first, and counts the ones past the limit", async () => {
    const db = await freshDb();
    await job(db, "j1", "Analyst", ago(30));
    const soon = await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(0, 5) });
    const later = await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(2) });
    // The stage window closes before the token does.
    const window = await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(6), closeAt: ahead(1) });
    // Not listed: too far out, already used, erased, a consented meeting, already expired.
    await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(5) });
    await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(1), status: "started", startedAt: ago(0, 1), consentAt: ago(0, 1) });
    await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(1), deletedAt: ago(0) });
    await interview(db, "j1", ago(5), { tokenExpiresAt: ahead(1), kind: "meeting", consentAt: ago(1) });
    await interview(db, "j1", ago(9), { tokenExpiresAt: ago(1) });

    const all = await loadComingUp(db, now);
    expect(all.expiring.map((e) => e.candidateId)).toEqual([soon, window, later]);
    expect(all.expiring[1]!.expiresAt).toBe(ahead(1).getTime());
    expect(all.expiringTotal).toBe(3);
    const capped = await loadComingUp(db, now, 2);
    expect(capped.expiring.map((e) => e.candidateId)).toEqual([soon, window]);
    expect(capped.expiringTotal).toBe(3);
  });

  it("lists calendar invitations and planned meetings of the next 7 days once each, and counts today's", async () => {
    const db = await freshDb();
    await job(db, "j1", "Analyst", ago(30));
    const meeting = await interview(db, "j1", ago(2), { kind: "meeting", meetingProvider: "google", meetingAt: ahead(0, 3) });
    const invited = await interview(db, "j1", ago(2));
    const both = await interview(db, "j1", ago(2), { kind: "meeting", meetingProvider: "google", meetingAt: ahead(2) });
    const erased = await interview(db, "j1", ago(2), { deletedAt: ago(0) });
    await interview(db, "j1", ago(2), { kind: "meeting", meetingProvider: "google", meetingAt: ahead(9) });
    const event = (id: string, candidateId: string, start: Date) =>
      db.insert(calendarEvents).values({ id, candidateId, provider: "google", eventId: `e-${id}`, calendarId: "primary", startsAt: start, endsAt: new Date(start.getTime() + HOUR), timeZone: "UTC", createdAt: ago(1) });
    await event("e1", invited, ahead(1));
    await event("e2", both, ahead(3));
    await event("e3", erased, ahead(1));

    const up = await loadComingUp(db, now);
    expect(up.scheduled.map((s) => [s.candidateId, s.startsAt])).toEqual([
      [meeting, ahead(0, 3).getTime()],
      [invited, ahead(1).getTime()],
      [both, ahead(3).getTime()],
    ]);
    expect(up.today).toBe(1);
    expect(up.scheduledTotal).toBe(3);
    const capped = await loadComingUp(db, now, 1);
    expect(capped.scheduled.map((s) => s.candidateId)).toEqual([meeting]);
    expect(capped.scheduledTotal).toBe(3);
    expect(capped.today).toBe(1);
  });

  it("is empty with nothing planned", async () => {
    const db = await freshDb();
    expect(await loadComingUp(db, now)).toEqual({ scheduled: [], scheduledTotal: 0, today: 0, expiring: [], expiringTotal: 0 });
  });
});
