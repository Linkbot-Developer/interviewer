import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createFeed, revokeFeed } from "@/lib/calendar-feed";
import { getDb, type Db } from "@/lib/db";
import { candidates, jobs, users } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { LEAD_MS, SLOT_MS, parseTiming, slots, type ParsedTiming } from "@/lib/timing";

const dir = mkdtempSync(path.join(tmpdir(), "interviewer-timing-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.APP_URL = "https://jobs.example.com";
process.env.RECRUITER_EMAIL = "Owner@Example.com";

const schedule = (await import("@/app/i/[token]/schedule/route")).POST;
const calendar = (await import("@/app/i/[token]/calendar/route")).GET;
const feed = (await import("@/app/feed/[token]/route")).GET;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const stamp = (ms: number) => `${new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
/** The first half-hour mark at least `ms` from now. */
const grid = (ms: number) => Math.ceil((Date.now() + ms) / SLOT_MS) * SLOT_MS;

describe("parseTiming", () => {
  const now = new Date("2027-03-01T00:00:00Z");
  const expiresAt = new Date("2027-03-08T00:00:00Z");
  const o = { now, expiresAt, minutes: 30 };

  it("treats a missing timing as any time", () => {
    expect(parseTiming(undefined, o)).toEqual({ timing: "anytime", scheduledAt: null, pickWindows: null });
    expect(parseTiming({ kind: "anytime" }, o)).toEqual({ timing: "anytime", scheduledAt: null, pickWindows: null });
  });

  it("keeps a fixed time that ends before the link expires, and refuses one in the past or past expiry", () => {
    expect(parseTiming({ kind: "fixed", at: "2027-03-02T09:30:00+07:00" }, o)).toEqual({ timing: "fixed", scheduledAt: new Date("2027-03-02T02:30:00Z"), pickWindows: null });
    expect(parseTiming({ kind: "fixed", at: "2027-02-28T12:00:00Z" }, o)).toEqual({ error: "The interview time is in the past." });
    expect(parseTiming({ kind: "fixed", at: "2027-03-07T23:45:00Z" }, o)).toHaveProperty("error");
  });

  it("sorts windows and refuses ones that are too short, over, past expiry, or too many", () => {
    const ok = parseTiming({ kind: "pick", windows: [{ from: "2027-03-03T09:00:00Z", to: "2027-03-03T12:00:00Z" }, { from: "2027-03-02T09:00:00Z", to: "2027-03-02T10:00:00Z" }] }, o) as ParsedTiming;
    expect(ok.timing).toBe("pick");
    expect(ok.pickWindows).toEqual([
      { from: Date.parse("2027-03-02T09:00:00Z"), to: Date.parse("2027-03-02T10:00:00Z") },
      { from: Date.parse("2027-03-03T09:00:00Z"), to: Date.parse("2027-03-03T12:00:00Z") },
    ]);
    expect(parseTiming({ kind: "pick", windows: [{ from: "2027-03-02T09:00:00Z", to: "2027-03-02T09:20:00Z" }] }, o)).toEqual({ error: "Window is shorter than the interview (30 minutes)." });
    expect(parseTiming({ kind: "pick", windows: [{ from: "2027-02-27T09:00:00Z", to: "2027-02-27T12:00:00Z" }] }, o)).toEqual({ error: "Window is already over." });
    expect(parseTiming({ kind: "pick", windows: [{ from: "2027-03-07T20:00:00Z", to: "2027-03-08T02:00:00Z" }] }, o)).toEqual({ error: "Window ends after the link expires. Pick a later expiry date." });
    expect(parseTiming({ kind: "pick", windows: [] }, o)).toHaveProperty("error");
    const six = Array.from({ length: 6 }, (_, i) => ({ from: `2027-03-0${2 + (i % 5)}T09:00:00Z`, to: `2027-03-0${2 + (i % 5)}T12:00:00Z` }));
    expect(parseTiming({ kind: "pick", windows: six }, o)).toEqual({ error: "Use at most 5 windows." });
  });
});

describe("slots", () => {
  const t0 = Date.parse("2027-03-02T09:00:00Z");

  it("offers half-hour starts with room to finish inside each window, without duplicates", () => {
    const s = slots([{ from: t0, to: t0 + 2 * HOUR }, { from: t0 + HOUR, to: t0 + 2 * HOUR }], 45, t0 - DAY);
    expect(s.map((t) => new Date(t).toISOString().slice(11, 16))).toEqual(["09:00", "09:30", "10:00"]);
  });

  it("starts at least the lead time from now, on the grid", () => {
    const now = t0 + 10 * MIN;
    expect(slots([{ from: t0, to: t0 + 2 * HOUR }], 30, now)[0]).toBe(Math.ceil((now + LEAD_MS) / SLOT_MS) * SLOT_MS);
  });
});

let db: Db;
beforeAll(async () => {
  db = await getDb();
  const now = new Date();
  const job = { title: "Senior Frontend Engineer", description: "React.", seniority: "Senior", lengthMinutes: 15 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: now, updatedAt: now });
});

describe("candidate routes", () => {
  const invite = async (timing?: ParsedTiming, over: Partial<typeof candidates.$inferInsert> = {}) => {
    const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Aisha Rahman", email: "aisha@example.com", ttlDays: 7, timing });
    if (Object.keys(over).length) await db.update(candidates).set(over).where(eq(candidates.id, candidate.id));
    return { id: candidate.id, token };
  };
  const pick = (token: string, startsAt: unknown) => schedule(new Request(`https://jobs.example.com/i/${token}/schedule`, { method: "POST", body: JSON.stringify({ startsAt }) }), { params: Promise.resolve({ token }) });
  const ics = (token: string, query = "") => calendar(new Request(`https://jobs.example.com/i/${token}/calendar${query}`), { params: Promise.resolve({ token }) });
  const from = grid(DAY);
  const windows = [{ from, to: from + 3 * HOUR }];

  it("stores an offered slot, after which the link's .ics carries it", async () => {
    const { id, token } = await invite({ timing: "pick", scheduledAt: null, pickWindows: windows });
    expect((await ics(token)).status).toBe(404);
    expect((await pick(token, from + 30 * MIN)).status).toBe(200);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, id));
    expect(row!.scheduledAt?.getTime()).toBe(from + 30 * MIN);
    const body = await (await ics(token)).text();
    expect(body).toContain(`DTSTART:${stamp(from + 30 * MIN)}`);
    expect(body).toContain(`UID:${id}@jobs.example.com`);
  });

  it("lets the candidate change the time, and refuses one outside the windows or off the grid", async () => {
    const { token } = await invite({ timing: "pick", scheduledAt: null, pickWindows: windows });
    expect((await pick(token, from)).status).toBe(200);
    expect((await pick(token, from + HOUR)).status).toBe(200);
    expect((await pick(token, from + 4 * HOUR)).status).toBe(409);
    expect((await pick(token, from + 10 * MIN)).status).toBe(409);
    expect((await pick(token, String(from))).status).toBe(409);
  });

  it("refuses an unknown token, a link not set to pick, a started interview and a cancelled link", async () => {
    expect((await pick("x".repeat(43), from)).status).toBe(404);
    expect((await pick("bad token", from)).status).toBe(404);
    const anytime = await invite();
    expect((await pick(anytime.token, from)).status).toBe(404);
    const started = await invite({ timing: "pick", scheduledAt: null, pickWindows: windows }, { status: "started" });
    expect((await pick(started.token, from)).status).toBe(404);
    const cancelled = await invite({ timing: "pick", scheduledAt: null, pickWindows: windows }, { cancelledAt: new Date() });
    expect((await pick(cancelled.token, from)).status).toBe(404);
  });

  it("gives an any-time link a reminder at the candidate's own time, inside the link's life only", async () => {
    const { token } = await invite();
    const at = grid(2 * DAY);
    const body = await (await ics(token, `?at=${at}`)).text();
    expect(body).toContain(`DTSTART:${stamp(at)}`);
    expect(body.replace(/\r\n /g, "")).toContain(`https://jobs.example.com/i/${token}`);
    expect((await ics(token, `?at=${Date.now() - HOUR}`)).status).toBe(404);
    expect((await ics(token, `?at=${Date.now() + 30 * DAY}`)).status).toBe(404);
    expect((await ics(token)).status).toBe(404);
    const google = await ics(token, `?at=${at}&to=google`);
    expect(google.status).toBe(303);
    expect(google.headers.get("location")).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  });

  it("ignores a reminder time when the interview already has a set time", async () => {
    const at = grid(DAY);
    const { token } = await invite({ timing: "fixed", scheduledAt: new Date(at), pickWindows: null });
    expect(await (await ics(token, `?at=${at + 3 * HOUR}`)).text()).toContain(`DTSTART:${stamp(at)}`);
  });
});

describe("the recruiter's calendar feed", () => {
  const get = (token: string) => feed(new Request(`https://jobs.example.com/feed/${token}`), { params: Promise.resolve({ token }) });
  let candidateToken = "";
  let candidateId = "";

  beforeAll(async () => {
    const r = await createInvite(db, { jobId: "job1", name: "Ben Okafor", email: "ben@example.com", ttlDays: 7, timing: { timing: "fixed", scheduledAt: new Date(grid(DAY)), pickWindows: null } });
    candidateToken = r.token;
    candidateId = r.candidate.id;
    const now = new Date();
    await db.insert(users).values([
      { id: "u1", email: "staff@example.com", name: "Staff", passwordHash: "x:y", createdAt: now, createdBy: "owner@example.com", passwordChangedAt: now },
      { id: "u2", email: "gone@example.com", name: "Gone", passwordHash: "x:y", createdAt: now, createdBy: "owner@example.com", passwordChangedAt: now, disabledAt: now },
    ]);
  });

  it("lists scheduled interviews with name, job and review link, never a candidate's interview link", async () => {
    const res = await get(await createFeed(db, "owner@example.com"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.text()).replace(/\r\n /g, "");
    expect(body).toContain("X-WR-CALNAME:Interviews");
    expect(body).toContain("SUMMARY:Interview: Ben Okafor (Senior Frontend Engineer)");
    expect(body).toContain(`URL:https://jobs.example.com/dashboard/candidates/${candidateId}`);
    expect(body).not.toContain("/i/");
    expect(body).not.toContain(candidateToken);
  });

  it("works for an enabled staff account, not for a disabled one", async () => {
    expect((await get(await createFeed(db, "staff@example.com"))).status).toBe(200);
    expect((await get(await createFeed(db, "gone@example.com"))).status).toBe(404);
  });

  it("stops working when revoked or replaced, and refuses an unknown or malformed token", async () => {
    const first = await createFeed(db, "staff@example.com");
    const second = await createFeed(db, "staff@example.com");
    expect((await get(first)).status).toBe(404);
    expect((await get(second)).status).toBe(200);
    await revokeFeed(db, "staff@example.com");
    expect((await get(second)).status).toBe(404);
    expect((await get("A".repeat(43))).status).toBe(404);
    expect((await get("../etc")).status).toBe(404);
  });
});
