import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => (await import("../helpers/next-request")).nextServer(await importOriginal<typeof import("next/server")>()));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { auditLog, calendarEvents, candidates } from "@/lib/db/schema";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { adjustInvite } from "@/app/dashboard/invites/actions";
import { candidateRow } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { ENV_EMAIL, HOUR, db, insertJob, invite, signInEnv, startedCandidate, useOpsDb } from "./p2-ops-fixture";

useOpsDb();

describe("invites: adjust an unused one", () => {
  const auditFor = (id: string) => db.select().from(auditLog).where(and(eq(auditLog.candidateId, id), eq(auditLog.action, "invite_adjusted")));
  const adjust = (candidateId: string, timeFactor: string, extra: Record<string, string> = {}) => adjustInvite(null, fd({ candidateId, timeFactor, ...extra }));

  it("changes extra time on an unstarted invite, and audits with no detail", async () => {
    await signInEnv();
    const { candidate } = await invite();
    expect(await adjust(candidate.id, "150")).toMatchObject({ ok: true, calendarNeedsResend: false });
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(150);
    const rows = await auditFor(candidate.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: ENV_EMAIL, jobId: "job1", detail: null });
    await adjust(candidate.id, "100");
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(100);
    expect((await auditFor(candidate.id)).every((r) => r.detail === null)).toBe(true);
  });

  it("never turns typed answers on: a stale form that still sends the field changes extra time only", async () => {
    await signInEnv();
    const { candidate } = await invite();
    for (const value of ["true", "on"]) {
      expect(await adjust(candidate.id, "125", { allowText: value })).toMatchObject({ ok: true });
      expect(await candidateRow(db, candidate.id)).toMatchObject({ timeFactor: 125, allowText: false });
    }
  });

  it("refuses a time allowance that is not on the list", async () => {
    await signInEnv();
    const { candidate } = await invite();
    for (const bad of ["130", "0", "-100", "abc", ""]) expect(await adjust(candidate.id, bad)).toMatchObject({ ok: false });
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(100);
    expect(await auditFor(candidate.id)).toHaveLength(0);
  });

  it("refuses a started, a completed, a deleted and a meeting invite, and an unknown one", async () => {
    await signInEnv();
    const s = await startedCandidate();
    expect(await adjust(s.id, "150")).toMatchObject({ ok: false, error: expect.stringMatching(/already started/i) });
    expect((await candidateRow(db, s.id)).timeFactor).toBe(100);

    const done = await invite();
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.id, done.candidate.id));
    expect(await adjust(done.candidate.id, "150")).toMatchObject({ ok: false });

    const del = await invite();
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, del.candidate.id));
    expect(await adjust(del.candidate.id, "150")).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });

    const meeting = await invite({ meeting: { provider: "zoom", ref: null, at: null } });
    expect(await adjust(meeting.candidate.id, "150")).toMatchObject({ ok: false, error: expect.stringMatching(/meeting/i) });

    expect(await adjust("nope", "150")).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });
    for (const id of [s.id, done.candidate.id, del.candidate.id, meeting.candidate.id]) expect(await auditFor(id)).toHaveLength(0);
  });

  it("does not change an invite whose link has been used", async () => {
    await signInEnv();
    const { candidate, token } = await invite();
    await consumeInvite(db, token, { state: initialState() });
    expect(await adjust(candidate.id, "200")).toMatchObject({ ok: false });
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(100);
  });

  it("tells the caller when a calendar invitation still shows the old length", async () => {
    await signInEnv();
    const { candidate } = await invite();
    await db.insert(calendarEvents).values({ id: `ev_${candidate.id}`, candidateId: candidate.id, provider: "google", eventId: "e", calendarId: "c", startsAt: new Date(), endsAt: new Date(Date.now() + HOUR), timeZone: "UTC", createdAt: new Date() });
    expect(await adjust(candidate.id, "150")).toMatchObject({ ok: true, calendarNeedsResend: true });
  });

  it("is for signed-in recruiters only", async () => {
    const { candidate } = await invite();
    await expect(adjust(candidate.id, "150")).rejects.toThrow("REDIRECT:/login");
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(100);
  });
});

describe("invites: duplicate email warning", () => {
  it("returns the ids of live invites on the same job with the same email, any case, and still creates", async () => {
    const first = await createInvite(db, { jobId: "job1", name: "A", email: "Dup.Person@Example.com", ttlDays: 7 });
    expect(first.duplicateOf).toEqual([]);
    const second = await createInvite(db, { jobId: "job1", name: "A again", email: " dup.person@example.com ", ttlDays: 7 });
    expect(second.duplicateOf).toEqual([first.candidate.id]);
    expect(second.candidate.id).not.toBe(first.candidate.id);
    expect(await candidateRow(db, second.candidate.id)).toBeDefined();
    const third = await createInvite(db, { jobId: "job1", name: "A third", email: "DUP.PERSON@EXAMPLE.COM", ttlDays: 7 });
    expect([...third.duplicateOf].sort()).toEqual([first.candidate.id, second.candidate.id].sort());
  });

  it("ignores other jobs and deleted candidates", async () => {
    await insertJob("job2", "Other", "Other role.");
    const a = await createInvite(db, { jobId: "job2", name: "A", email: "solo@example.com", ttlDays: 7 });
    expect((await createInvite(db, { jobId: "job1", name: "A", email: "solo@example.com", ttlDays: 7 })).duplicateOf).toEqual([]);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, a.candidate.id));
    expect((await createInvite(db, { jobId: "job2", name: "A", email: "solo@example.com", ttlDays: 7 })).duplicateOf).toEqual([]);
  });
});
