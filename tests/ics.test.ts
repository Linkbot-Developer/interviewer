import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { googleCalendarUrl, icsFile, type InterviewEvent } from "@/lib/ics";
import { createInvite, generateToken } from "@/lib/invite";

const dir = mkdtempSync(path.join(tmpdir(), "interviewer-ics-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.APP_URL = "https://jobs.example.com";

const { GET } = await import("@/app/i/[token]/calendar/route");

const event: InterviewEvent = {
  uid: "cand1@jobs.example.com",
  sequence: 1767000000,
  // 09:30 in Jakarta (UTC+7) is 02:30 UTC.
  start: new Date("2027-03-02T09:30:00+07:00"),
  end: new Date("2027-03-02T10:05:00+07:00"),
  title: "AI interview: Designer, Senior (Acme; Co)",
  description: "Open your link:\nhttps://jobs.example.com/i/abc_DEF-123",
  url: "https://jobs.example.com/i/abc_DEF-123",
};

/** Content lines with folding undone (RFC 5545 3.1). */
const unfold = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");

describe("the .ics file", () => {
  const ics = icsFile(event, new Date("2027-02-01T00:00:00Z"));
  const lines = unfold(ics);

  it("is one VEVENT in a VCALENDAR with CRLF lines of at most 75 octets", () => {
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/);
    for (const raw of ics.split("\r\n")) expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(75);
  });

  it("puts the start and end at the right instant whatever zone the time was given in", () => {
    expect(lines).toContain("DTSTART:20270302T023000Z");
    expect(lines).toContain("DTEND:20270302T030500Z");
    expect(lines).toContain("DTSTAMP:20270201T000000Z");
  });

  it("keeps the UID stable and carries the sequence", () => {
    expect(lines).toContain("UID:cand1@jobs.example.com");
    expect(lines).toContain("SEQUENCE:1767000000");
    expect(unfold(icsFile({ ...event, start: new Date("2027-03-03T02:30:00Z") }))).toContain("UID:cand1@jobs.example.com");
  });

  it("carries the private link in the description and URL, with text escaped", () => {
    expect(lines).toContain("URL:https://jobs.example.com/i/abc_DEF-123");
    expect(lines).toContain("DESCRIPTION:Open your link:\\nhttps://jobs.example.com/i/abc_DEF-123");
    expect(lines).toContain("SUMMARY:AI interview: Designer\\, Senior (Acme\\; Co)");
  });

  it("folds long lines without splitting a character", () => {
    const long = unfold(icsFile({ ...event, description: "é".repeat(100) }));
    expect(long).toContain(`DESCRIPTION:${"é".repeat(100)}`);
  });
});

describe("the Google Calendar link", () => {
  it("opens an event with the same times, title and link", () => {
    const u = new URL(googleCalendarUrl(event));
    expect(u.origin + u.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(u.searchParams.get("action")).toBe("TEMPLATE");
    expect(u.searchParams.get("dates")).toBe("20270302T023000Z/20270302T030500Z");
    expect(u.searchParams.get("text")).toBe(event.title);
    expect(u.searchParams.get("details")).toContain("https://jobs.example.com/i/abc_DEF-123");
  });
});

describe("the .ics download route", () => {
  let db: Db;
  const at = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const get = (token: string) => GET(new Request(`http://localhost/i/${token}/calendar`), { params: Promise.resolve({ token }) });

  beforeAll(async () => {
    db = await getDb();
    const job = { title: "Senior Frontend Engineer", description: "React.", seniority: "Senior", lengthMinutes: 15 };
    const now = new Date();
    await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: now, updatedAt: now });
  });

  const invite = (name: string, email: string, scheduledAt: Date | null = at) => createInvite(db, { jobId: "job1", name, email, ttlDays: 7, scheduledAt });

  it("gives the link's holder their own event, and nothing of another candidate", async () => {
    const mine = await invite("Sam Lee", "sam@example.com");
    const theirs = await invite("Ana Diaz", "ana@example.com");
    const res = await get(mine.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.text();
    expect(body).toContain(`UID:${mine.candidate.id}@jobs.example.com`);
    expect(unfold(body).join("\n")).toContain(`https://jobs.example.com/i/${mine.token}`);
    expect(body).toContain(`DTSTART:${at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
    expect(body).not.toContain(theirs.token);
    expect(body).not.toContain(theirs.candidate.id);
    expect(body).not.toMatch(/sam@example\.com|Sam Lee|ana@example\.com/);
  });

  it("refuses an unknown or malformed token", async () => {
    expect((await get(generateToken())).status).toBe(404);
    expect((await get("../../etc")).status).toBe(404);
  });

  it("refuses a cancelled, erased or expired link, and one with no planned time", async () => {
    const cancelled = await invite("C", "c@example.com");
    await db.update(candidates).set({ cancelledAt: new Date() }).where(eq(candidates.id, cancelled.candidate.id));
    const erased = await invite("E", "e@example.com");
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, erased.candidate.id));
    const expired = await invite("X", "x@example.com");
    await db.update(candidates).set({ tokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(candidates.id, expired.candidate.id));
    const untimed = await invite("U", "u@example.com", null);
    for (const t of [cancelled.token, erased.token, expired.token, untimed.token]) expect((await get(t)).status).toBe(404);
  });
});
