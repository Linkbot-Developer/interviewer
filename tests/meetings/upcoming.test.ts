import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { auditLog, calendarEvents, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { CALENDARS, invitationText, sendInvitation } from "@/lib/meetings/calendar";
import { compare, countUpcoming, inspectUpcoming, upcomingInterviews, type UpcomingRow } from "@/lib/meetings/upcoming";
import { CalendarError } from "@/lib/meetings/types";
import { deleteCandidateData } from "@/lib/retention";

let db: Db;
const t0 = new Date("2026-12-14T09:00:00Z");
const DAY = 24 * 3600_000;

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-upcoming-"));
  db = await openDb(`file:${path.join(dir, "test.db")}`);
  const job = { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: t0, updatedAt: t0 });
});
afterEach(() => vi.restoreAllMocks());

const text = invitationText({ agencyName: "Acme", jobTitle: "Finance Lead", link: "https://app/i/secret-token", minutes: 30, invite: { kind: "ai" } });
const person = async (name: string) => (await createInvite(db, { jobId: "job1", name, email: `${name.split(" ")[0]!.toLowerCase()}@example.com`, ttlDays: 7, now: t0 })).candidate;
const when = (start: Date) => ({ start, end: new Date(start.getTime() + 35 * 60_000), timeZone: "Asia/Singapore" });
const spyLark = (eventId: string) => vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId, calendarId: "cal1" });

describe("an invitation made by a person who signed in to Lark", () => {
  it("goes on their calendar by id, and the event records whose it is", async () => {
    const schedule = spyLark("ev-alice");
    const c = await person("Dewi Lestari");
    const start = new Date(Date.now() + 3 * DAY);
    expect(await sendInvitation(db, { provider: "lark", candidate: c, text, when: when(start), actor: "recruiter@example.com", organizer: { provider: "lark", id: "ou_alice", name: "Alice Tan" } })).toEqual({ ok: true });
    expect(schedule.mock.calls[0]![0].organizerId).toBe("ou_alice");
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.eventId, "ev-alice"));
    expect(row).toMatchObject({ organizerRef: "lark:ou_alice", organizerName: "Alice Tan" });
  });

  it("is left alone when nobody signed in: the configured organizer is used and no person is recorded", async () => {
    const schedule = spyLark("ev-shared");
    const c = await person("Budi Santoso");
    await sendInvitation(db, { provider: "lark", candidate: c, text, when: when(new Date(Date.now() + 4 * DAY)), actor: "recruiter@example.com" });
    expect(schedule.mock.calls[0]![0].organizerId).toBeUndefined();
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.eventId, "ev-shared"));
    expect(row!.organizerRef).toBeNull();
    expect(row!.organizerName).toBeNull();
  });

  it("ignores a Lark person when the calendar in use is another provider", async () => {
    const google = vi.spyOn(CALENDARS.google, "schedule").mockResolvedValue({ provider: "google", eventId: "ev-g", calendarId: "primary" });
    const c = await person("Citra Dewi");
    await sendInvitation(db, { provider: "google", candidate: c, text, when: when(new Date(Date.now() + 4 * DAY)), actor: "recruiter@example.com", organizer: { provider: "lark", id: "ou_alice", name: "Alice Tan" } });
    expect(google.mock.calls[0]![0].organizerId).toBeUndefined();
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.eventId, "ev-g"));
    expect(row!.organizerRef).toBeNull();
  });

  it("keeps the private link out of the audit trail", async () => {
    const entries = await db.select().from(auditLog).where(eq(auditLog.action, "calendar_invite_sent"));
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain("secret-token");
  });
});

describe("upcomingInterviews", () => {
  it("lists scheduled interviews soonest first with who they are for, and leaves out the past, the cancelled and the erased", async () => {
    const soon = await person("Eka Putri");
    const later = await person("Fajar Nugroho");
    const old = await person("Gita Lestari");
    const erased = await person("Hadi Wijaya");
    const cancelled = await person("Indah Sari");
    const now = new Date();
    const make = async (id: string, c: { id: string }, start: Date, extra: Partial<typeof calendarEvents.$inferInsert> = {}) =>
      db.insert(calendarEvents).values({ id, candidateId: c.id, provider: "lark", eventId: `e-${id}`, calendarId: "cal1", startsAt: start, endsAt: new Date(start.getTime() + 35 * 60_000), timeZone: "UTC", createdAt: now, ...extra });
    await make("u-later", later, new Date(now.getTime() + 5 * DAY), { organizerRef: "lark:ou_bob", organizerName: "Bob Lim" });
    await make("u-soon", soon, new Date(now.getTime() + 1 * DAY));
    await make("u-old", old, new Date(now.getTime() - 3 * DAY));
    await make("u-erased", erased, new Date(now.getTime() + 2 * DAY));
    await make("u-cancelled", cancelled, new Date(now.getTime() + 2 * DAY), { cancelledAt: now });
    spyLark("noop");
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    await deleteCandidateData(db, erased.id, "test", "test", false);

    const upcoming = await upcomingInterviews(db);
    const mine = upcoming.map((r) => r.id).filter((id) => id.startsWith("u-"));
    expect(mine).toEqual(["u-soon", "u-later"]);
    expect(upcoming.find((r) => r.id === "u-later")).toMatchObject({ candidateName: "Fajar Nugroho", jobTitle: "Finance Lead", organizerName: "Bob Lim", organizerRef: "lark:ou_bob" });
  });

  it("limits how many it returns", async () => {
    expect((await upcomingInterviews(db, { limit: 1 })).length).toBe(1);
  });
});

describe("countUpcoming", () => {
  it("counts the interviews upcomingInterviews lists, up to the cap", async () => {
    const listed = (await upcomingInterviews(db, { limit: 100 })).length;
    expect(listed).toBeGreaterThan(1);
    expect(await countUpcoming(db, { cap: 100 })).toBe(listed);
    expect(await countUpcoming(db, { cap: 1 })).toBe(1);
  });
});

describe("compare", () => {
  const row = { startsAt: new Date("2026-12-21T03:00:00Z"), endsAt: new Date("2026-12-21T03:35:00Z") };

  it("is ok when the time is the same, even by a few seconds of rounding, and carries the answers", () => {
    expect(compare(row, { gone: false, start: new Date("2026-12-21T03:00:20Z"), recruiter: "accepted", candidate: "pending" })).toEqual({ state: "ok", recruiter: "accepted", candidate: "pending" });
  });

  it("is moved, with the new time, when it was changed in the calendar by a minute or more", () => {
    const moved = compare(row, { gone: false, start: new Date("2026-12-21T05:00:00Z"), end: new Date("2026-12-21T05:35:00Z"), recruiter: "accepted", candidate: "accepted" });
    expect(moved).toMatchObject({ state: "moved", start: new Date("2026-12-21T05:00:00Z"), end: new Date("2026-12-21T05:35:00Z") });
  });

  it("is moved with the same length when only the start came back", () => {
    const moved = compare(row, { gone: false, start: new Date("2026-12-21T05:00:00Z"), recruiter: null, candidate: null });
    expect(moved).toMatchObject({ state: "moved", end: new Date("2026-12-21T05:35:00Z") });
  });

  it("is gone when the event was removed", () => {
    expect(compare(row, { gone: true, recruiter: null, candidate: null })).toEqual({ state: "gone" });
  });
});

describe("inspectUpcoming", () => {
  const rows = (n: number): UpcomingRow[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `r${i}`,
      provider: "lark" as const,
      eventId: `e${i}`,
      calendarId: "cal1",
      startsAt: new Date("2026-12-21T03:00:00Z"),
      endsAt: new Date("2026-12-21T03:35:00Z"),
      timeZone: "UTC",
      organizerRef: null,
      organizerName: null,
      candidateId: `c${i}`,
      candidateName: "X",
      jobId: "job1",
      jobTitle: "Finance Lead",
    }));

  it("asks the calendar about each event and compares", async () => {
    const inspect = vi.spyOn(CALENDARS.lark, "inspect").mockResolvedValue({ gone: false, start: new Date("2026-12-21T03:00:00Z"), recruiter: "accepted", candidate: "accepted" });
    const out = await inspectUpcoming(rows(2));
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(out.get("r0")).toEqual({ state: "ok", recruiter: "accepted", candidate: "accepted" });
  });

  it("marks one event unknown when its lookup fails, and still answers for the others", async () => {
    const inspect = vi.spyOn(CALENDARS.lark, "inspect");
    inspect.mockRejectedValueOnce(new CalendarError("Lark is unavailable.", "lark", 503));
    inspect.mockResolvedValue({ gone: true, recruiter: null, candidate: null });
    const out = await inspectUpcoming(rows(2));
    expect([out.get("r0")!.state, out.get("r1")!.state].sort()).toEqual(["gone", "unknown"]);
  });

  it("asks about at most the cap, and calls the rest unknown", async () => {
    const inspect = vi.spyOn(CALENDARS.lark, "inspect").mockResolvedValue({ gone: true, recruiter: null, candidate: null });
    const out = await inspectUpcoming(rows(5), 2);
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(out.get("r4")).toEqual({ state: "unknown" });
  });

  it("calls an event unknown when its calendar cannot be asked", async () => {
    const google = rows(1).map((r) => ({ ...r, provider: "google" as const }));
    const out = await inspectUpcoming(google);
    expect(out.get("r0")).toEqual({ state: "unknown" });
  });
});
