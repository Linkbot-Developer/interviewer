import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { auditLog, settings } from "@/lib/db/schema";
import { openMeetingDb } from "./meeting-db";

const jar = new Map<string, string>();
let testDb: Db;
let signedIn: { email: string; sessionId: string } | null = { email: "recruiter@example.com", sessionId: "sess-1" };

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, opts?: { maxAge?: number }) => void (opts?.maxAge === 0 || value === "" ? jar.delete(name) : jar.set(name, value)),
  }),
}));
vi.mock("@/lib/auth", () => ({
  getRecruiter: async () => signedIn,
  requireRecruiter: async () => {
    if (!signedIn) throw new Error("NEXT_REDIRECT");
    return signedIn;
  },
}));
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => testDb }));

const APP = "https://interviewer.example.com";
const ENV = { LARK_APP_ID: "cli_test", LARK_APP_SECRET: "secret-do-not-leak", LARK_API_BASE: "", LARK_CALENDAR_ID: "", APP_URL: APP, SESSION_SECRET: "unit-test-secret-that-is-long-enough-000001", CALENDAR_ORGANIZER_EMAIL: "shared@agency.example" };

beforeAll(async () => {
  testDb = await openMeetingDb("larkflow", "Billing.");
  await testDb.update(settings).set({ calendarProvider: "lark" }).where(eq(settings.id, 1));
});
beforeEach(() => {
  jar.clear();
  signedIn = { email: "recruiter@example.com", sessionId: "sess-1" };
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const req = (p: string) => new NextRequest(`${APP}${p}`);
const locationOf = (res: Response) => new URL(res.headers.get("location")!);
const stateOf = (res: Response) => locationOf(res).searchParams.get("state")!;
const connect = async (next = "/dashboard/jobs/job1") => (await import("@/app/api/lark/connect/route")).GET(req(`/api/lark/connect?next=${encodeURIComponent(next)}`));
const callback = async (q: string) => (await import("@/app/api/lark/callback/route")).GET(req(`/api/lark/callback?${q}`));
const callbackOutcome = async (q: string) => locationOf(await callback(q)).searchParams.get("lark");

function stubLark() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const p = new URL(url).pathname;
      if (p.endsWith("/authen/v2/oauth/token")) return Response.json({ code: 0, access_token: "u-user-token" });
      if (p.endsWith("/authen/v1/user_info")) return Response.json({ code: 0, data: { open_id: "ou_alice", name: "Alice Tan" } });
      throw new Error(`unrouted ${p}`);
    }),
  );
}

describe("Connect Lark", () => {
  it("sends a signed-in recruiter to Lark with a fresh state and the site's own return address", async () => {
    const res = await connect();
    const to = locationOf(res);
    expect(to.origin).toBe("https://accounts.larksuite.com");
    expect(to.searchParams.get("client_id")).toBe("cli_test");
    expect(to.searchParams.get("redirect_uri")).toBe(`${APP}/api/lark/callback`);
    expect(stateOf(res)).toMatch(/^[0-9a-f]{32}$/);
    expect(res.headers.get("location")).not.toContain("secret-do-not-leak");
    expect(jar.has("lark_state")).toBe(true);
  });

  it("sends nobody to Lark when not signed in to the app", async () => {
    signedIn = null;
    const res = await connect();
    expect(locationOf(res).pathname).toBe("/login");
    expect(jar.size).toBe(0);
  });

  it("goes back with a notice when Lark is not set up", async () => {
    vi.stubEnv("LARK_APP_ID", "");
    const to = locationOf(await connect());
    expect(to.pathname).toBe("/dashboard/jobs/job1");
    expect(to.searchParams.get("lark")).toBe("unavailable");
  });

  it("will not be used to send people to another site afterwards", async () => {
    const state = stateOf(await connect("https://evil.example/phish"));
    stubLark();
    expect(locationOf(await callback(`code=abc&state=${state}`)).origin).toBe(APP);
  });
});

describe("the return from Lark", () => {
  it("remembers who the person is on this device, returns them to where they were, and audits it by name", async () => {
    const state = stateOf(await connect("/dashboard/jobs/job1"));
    stubLark();
    const back = locationOf(await callback(`code=one-time&state=${state}`));
    expect(back.pathname).toBe("/dashboard/jobs/job1");
    expect(back.searchParams.get("lark")).toBe("connected");
    const { getLarkPerson } = await import("@/lib/meetings/lark-identity");
    expect(await getLarkPerson("sess-1")).toEqual({ id: "ou_alice", name: "Alice Tan" });
    const [entry] = await testDb.select().from(auditLog).where(eq(auditLog.action, "calendar_account_connected"));
    expect(entry).toMatchObject({ actor: "recruiter@example.com", detail: "lark: Alice Tan" });
    expect(JSON.stringify(entry)).not.toContain("ou_alice");
    expect(jar.has("lark_state")).toBe(false);
  });

  it("refuses a state it did not issue, and connects nobody", async () => {
    await connect();
    stubLark();
    expect(await callbackOutcome("code=one-time&state=deadbeef")).toBe("failed");
    const { getLarkPerson } = await import("@/lib/meetings/lark-identity");
    expect(await getLarkPerson("sess-1")).toBeNull();
  });

  it("refuses a state started in another session", async () => {
    const state = stateOf(await connect());
    signedIn = { email: "recruiter@example.com", sessionId: "sess-2" };
    stubLark();
    expect(await callbackOutcome(`code=c&state=${state}`)).toBe("failed");
  });

  it("uses a state once", async () => {
    const state = stateOf(await connect());
    stubLark();
    await callback(`code=c&state=${state}`);
    expect(await callbackOutcome(`code=c&state=${state}`)).toBe("failed");
  });

  it("treats a refusal at Lark, a missing code and a failed exchange as a failure, never a crash", async () => {
    stubLark();
    let state = stateOf(await connect());
    expect(await callbackOutcome(`error=access_denied&state=${state}`)).toBe("failed");
    state = stateOf(await connect());
    expect(await callbackOutcome(`state=${state}`)).toBe("failed");
    state = stateOf(await connect());
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: 20064, error: "invalid_grant" }, { status: 400 })));
    expect(await callbackOutcome(`code=bad&state=${state}`)).toBe("failed");
  });

  it("does not hand one person's connection to another session on the same device", async () => {
    const state = stateOf(await connect());
    stubLark();
    await callback(`code=c&state=${state}`);
    const { getLarkPerson } = await import("@/lib/meetings/lark-identity");
    expect(await getLarkPerson("sess-1")).not.toBeNull();
    expect(await getLarkPerson("sess-2")).toBeNull();
  });
});

describe("currentOrganizer and Not you?", () => {
  it("names the connected person for Lark only, and forgets them on request", async () => {
    const { setLarkPerson, currentOrganizer } = await import("@/lib/meetings/lark-identity");
    expect(await currentOrganizer("lark")).toBeUndefined();
    await setLarkPerson("sess-1", { id: "ou_alice", name: "Alice Tan" });
    expect(await currentOrganizer("lark")).toEqual({ provider: "lark", id: "ou_alice", name: "Alice Tan" });
    expect(await currentOrganizer("google")).toBeUndefined();
    expect(await currentOrganizer(null)).toBeUndefined();
    const { disconnectCalendarAccountAction } = await import("@/app/dashboard/calendar-actions");
    await disconnectCalendarAccountAction();
    expect(await currentOrganizer("lark")).toBeUndefined();
    const entries = await testDb.select().from(auditLog).where(eq(auditLog.action, "calendar_account_disconnected"));
    expect(entries[0]).toMatchObject({ detail: "lark: Alice Tan" });
  });
});

describe("checkAvailabilityAction", () => {
  const soon = () => new Date(Date.now() + 2 * 24 * 3600_000);
  const ask = async (start: Date, extra: { timeFactor?: number; timeZone?: string } = {}) => {
    const { checkAvailabilityAction } = await import("@/app/dashboard/calendar-actions");
    return checkAvailabilityAction({ jobId: "job1", startsAt: start.toISOString(), timeFactor: extra.timeFactor ?? 100, timeZone: extra.timeZone ?? "UTC" });
  };
  type Busy = (who: { id?: string; email?: string }, from: Date, to: Date) => Promise<{ start: Date; end: Date }[]>;
  const adapter = async () => (await import("@/lib/meetings/calendar")).CALENDARS.lark as { busy?: Busy };
  let original: Busy | undefined;
  beforeEach(async () => {
    original = (await adapter()).busy;
  });
  afterEach(async () => {
    (await adapter()).busy = original;
  });
  const spyBusy = async (impl: Busy) => {
    const spy = vi.fn(impl);
    (await adapter()).busy = spy;
    return spy;
  };

  it("says free when nothing overlaps, checking the connected person's own calendar by id", async () => {
    const { setLarkPerson } = await import("@/lib/meetings/lark-identity");
    await setLarkPerson("sess-1", { id: "ou_alice", name: "Alice Tan" });
    const busy = await spyBusy(async () => []);
    expect(await ask(soon())).toEqual({ state: "free" });
    expect(busy.mock.calls[0]![0]).toEqual({ id: "ou_alice" });
  });

  it("checks the configured calendar when nobody has connected", async () => {
    const busy = await spyBusy(async () => []);
    await ask(soon());
    expect(busy.mock.calls[0]![0]).toEqual({ email: "shared@agency.example" });
  });

  it("says busy with the clashing window and free times that are not busy, and nothing but times", async () => {
    const start = new Date(Date.UTC(2027, 0, 12, 3, 0));
    vi.setSystemTime(new Date(Date.UTC(2027, 0, 11, 0, 0)));
    try {
      await spyBusy(async () => [{ start: new Date(start.getTime() - 15 * 60_000), end: new Date(start.getTime() + 45 * 60_000) }]);
      const answer = await ask(start, { timeZone: "Asia/Singapore" });
      expect(answer.state).toBe("busy");
      if (answer.state !== "busy") return;
      expect(Object.keys(answer.conflicts[0]!).sort()).toEqual(["end", "start"]);
      expect(answer.suggestions.length).toBeGreaterThan(0);
      for (const s of answer.suggestions) expect(new Date(s).getTime()).toBeGreaterThanOrEqual(start.getTime() + 35 * 60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives extra time its due: a 2x person needs a longer free slot", async () => {
    const start = soon();
    await spyBusy(async () => [{ start: new Date(start.getTime() + 40 * 60_000), end: new Date(start.getTime() + 100 * 60_000) }]);
    expect((await ask(start, { timeFactor: 100 })).state).toBe("free");
    expect((await ask(start, { timeFactor: 200 })).state).toBe("busy");
  });

  it("answers unknown, not an error, for a time that makes no sense, a stranger's job, or a past time", async () => {
    await spyBusy(async () => []);
    const { checkAvailabilityAction } = await import("@/app/dashboard/calendar-actions");
    expect(await checkAvailabilityAction({ jobId: "job1", startsAt: "nonsense", timeFactor: 100, timeZone: "UTC" })).toEqual({ state: "unknown" });
    expect(await checkAvailabilityAction({ jobId: "nope", startsAt: soon().toISOString(), timeFactor: 100, timeZone: "UTC" })).toEqual({ state: "unknown" });
    expect(await ask(new Date(Date.now() - 24 * 3600_000))).toEqual({ state: "unknown" });
  });

  it("answers unknown when the calendar cannot report busy times, and an error that leaks nothing when it fails", async () => {
    (await adapter()).busy = undefined;
    expect(await ask(soon())).toEqual({ state: "unknown" });
    await spyBusy(async () => {
      throw new Error("Bearer t-secret boom");
    });
    const failed = await ask(soon());
    expect(failed.state).toBe("error");
    expect(JSON.stringify(failed)).not.toContain("t-secret");
  });

  it("needs a signed-in recruiter", async () => {
    signedIn = null;
    await expect(ask(soon())).rejects.toThrow("NEXT_REDIRECT");
  });
});
