import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { initialState } from "@/lib/interview/state";
import { candidateFromSession, consumeInvite, createInvite, findByToken, generateToken, hashToken, inviteStatus, sessionCookieValue } from "@/lib/invite";
import { seedJob, tempDbFile } from "./helpers/app-db";

let db: Db;
const DAY = 24 * 60 * 60 * 1000;
const t0 = new Date("2026-01-10T09:00:00Z");
const start = (now: Date) => ({ state: initialState(), now });

beforeAll(async () => {
  db = await openDb(`file:${tempDbFile("test")}`);
  await seedJob(db, { at: t0 });
});

const invite = () => createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0 });

describe("invite tokens", () => {
  it("are long, unique and stored only as a hash", async () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
    const { candidate, token } = await invite();
    expect(candidate.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(candidate)).not.toContain(token);
    expect((await findByToken(db, token))?.id).toBe(candidate.id);
    expect(await findByToken(db, generateToken())).toBeUndefined();
  });

  it("expire after the TTL", async () => {
    const { candidate, token } = await invite();
    expect(inviteStatus(candidate, new Date(t0.getTime() + 6 * DAY))).toBe("invited");
    expect(inviteStatus(candidate, new Date(t0.getTime() + 7 * DAY))).toBe("expired");
    const late = await consumeInvite(db, token, start(new Date(t0.getTime() + 7 * DAY + 1)));
    expect(late).toEqual({ ok: false, reason: "expired" });
    const onTime = await consumeInvite(db, token, start(new Date(t0.getTime() + 7 * DAY - 1000)));
    expect(onTime.ok).toBe(true);
  });

  it("are single-use", async () => {
    const { token } = await invite();
    const first = await consumeInvite(db, token, start(t0));
    expect(first.ok).toBe(true);
    const second = await consumeInvite(db, token, start(new Date(t0.getTime() + 1000)));
    expect(second).toEqual({ ok: false, reason: "used" });
    if (!first.ok) return;
    expect(first.candidate.status).toBe("started");
    expect(inviteStatus(first.candidate, new Date(t0.getTime() + 30 * DAY))).toBe("started");
  });

  it("let only one of two simultaneous starts through", async () => {
    const { token } = await invite();
    const results = await Promise.all([consumeInvite(db, token, start(t0)), consumeInvite(db, token, start(t0))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("bind the interview to the session key issued at start", async () => {
    const { token } = await invite();
    const started = await consumeInvite(db, token, start(t0));
    if (!started.ok) throw new Error("expected start to succeed");
    const cookie = sessionCookieValue(started.candidate.id, started.sessionKey);
    expect((await candidateFromSession(db, cookie))?.id).toBe(started.candidate.id);
    expect(await candidateFromSession(db, sessionCookieValue(started.candidate.id, generateToken()))).toBeUndefined();
    expect(await candidateFromSession(db, undefined)).toBeUndefined();
  });

  it("reject unknown tokens", async () => {
    expect(await consumeInvite(db, generateToken(), start(t0))).toEqual({ ok: false, reason: "not_found" });
    expect(await consumeInvite(db, "short", start(t0))).toEqual({ ok: false, reason: "not_found" });
  });
});
