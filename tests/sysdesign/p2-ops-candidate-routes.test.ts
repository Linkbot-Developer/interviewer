import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => (await import("../helpers/next-request")).nextServer(await importOriginal<typeof import("next/server")>()));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { candidates, integrityEvents, rateLimits } from "@/lib/db/schema";
import { effectiveNoticeVersion } from "@/lib/processors";
import { summarizeIntegrity } from "@/lib/integrity";
import { CANDIDATE_COOKIE } from "@/lib/invite";
import { POST as startPost } from "@/app/api/interview/start/route";
import { POST as eventsPost } from "@/app/api/interview/events/route";
import { candidateRow } from "../helpers/app-db";
import { jar } from "../helpers/next-request";
import { db, invite, startedCandidate, useOpsDb } from "./p2-ops-fixture";

useOpsDb();

describe("start route: notice version echo", () => {
  const post = (token: string, extra: Record<string, unknown> = {}) =>
    startPost(new Request("http://localhost/api/interview/start", { method: "POST", body: JSON.stringify({ token, consent: true, mode: "voice", ...extra }) }));

  it("answers 409 with the exact message for a different version and consumes nothing", async () => {
    const { candidate, token } = await invite();
    const res = await post(token, { noticeVersion: "1999-01-01" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The notice has changed. Reload the page and read it again." });
    const after = await candidateRow(db, candidate.id);
    expect(after.tokenConsumedAt).toBeNull();
    expect(after.status).toBe("invited");
    expect(jar.has(CANDIDATE_COOKIE)).toBe(false);
    expect(await db.select().from(rateLimits)).toHaveLength(0);
    expect((await post(token, { noticeVersion: effectiveNoticeVersion() })).status).toBe(200);
  });

  it("accepts the current version and records it", async () => {
    const { candidate, token } = await invite();
    expect((await post(token, { noticeVersion: effectiveNoticeVersion() })).status).toBe(200);
    expect((await candidateRow(db, candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());
  });

  it("refuses a request without a version (round-7 re-check B1): consent is never stored against a notice the candidate did not see", async () => {
    const { token, candidate } = await invite();
    expect((await post(token)).status).toBe(400);
    expect((await candidateRow(db, candidate.id)).tokenConsumedAt).toBeNull();
  });

  it("rejects a version that is not a short string", async () => {
    const { token } = await invite();
    expect((await post(token, { noticeVersion: 5 })).status).toBe(400);
    expect((await post(token, { noticeVersion: "x".repeat(200) })).status).toBe(400);
  });

  it("refuses the retired typed mode even for an invite that allowed typing, leaves the link usable, and starts it by voice", async () => {
    const { candidate, token } = await invite();
    await db.update(candidates).set({ allowText: true }).where(eq(candidates.id, candidate.id));
    expect((await post(token, { mode: "text", noticeVersion: effectiveNoticeVersion() })).status).toBe(400);
    expect(await candidateRow(db, candidate.id)).toMatchObject({ status: "invited", tokenConsumedAt: null });
    expect((await post(token, { noticeVersion: effectiveNoticeVersion() })).status).toBe(200);
    expect((await candidateRow(db, candidate.id)).mode).toBe("voice");
  });
});

describe("integrity events: typed text is a count only", () => {
  const send = (body: Record<string, unknown>) => eventsPost(new Request("http://localhost/api/interview/events", { method: "POST", body: JSON.stringify(body) }));
  const events = (id: string) => db.select().from(integrityEvents).where(eq(integrityEvents.candidateId, id));

  it("stores no characters even when the client sends them", async () => {
    const c = await startedCandidate();
    expect((await send({ type: "typed_text", detail: "my bank pin is 4921" })).status).toBe(200);
    const stored = await events(c.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.detail).toBe("19 characters typed");
    expect(JSON.stringify(await db.select().from(integrityEvents))).not.toMatch(/bank pin|4921/);
  });

  it("takes an explicit count from an updated client, and the count wins over text", async () => {
    const c = await startedCandidate();
    await send({ type: "typed_text", count: 42 });
    await send({ type: "typed_text", count: 1, detail: "ignored text" });
    expect((await events(c.id)).map((e) => e.detail)).toEqual(["42 characters typed", "1 character typed"]);
  });

  it("ignores empty and invalid counts, and leaves other event details alone", async () => {
    const c = await startedCandidate();
    await send({ type: "typed_text", count: 0 });
    await send({ type: "typed_text" });
    expect((await send({ type: "typed_text", count: -3 })).status).toBe(400);
    expect((await send({ type: "typed_text", count: 5000 })).status).toBe(400);
    await send({ type: "tab_hidden", detail: "away for 12s" });
    expect((await events(c.id)).map((e) => [e.type, e.detail])).toEqual([["tab_hidden", "away for 12s"]]);
  });

  it("summarises new rows as a count the page can render, and still reads old rows", () => {
    const fresh = summarizeIntegrity([
      { type: "typed_text", detail: "42 characters typed" },
      { type: "typed_text", detail: "1 character typed" },
    ]);
    expect(fresh.typedCharacters).toBe(43);
    expect(fresh.typedText).toBe("43 characters typed");

    const legacy = summarizeIntegrity([{ type: "typed_text", detail: "hello" }, { type: "typed_text", detail: " world" }]);
    expect(legacy.typedCharacters).toBe(11);
    expect(legacy.typedText).toBe("hello world");

    const mixed = summarizeIntegrity([{ type: "typed_text", detail: "hi" }, { type: "typed_text", detail: "10 characters typed" }]);
    expect(mixed.typedCharacters).toBe(12);
    expect(mixed.typedText).toBe("hi (and 10 characters typed)");

    expect(summarizeIntegrity([]).typedText).toBe("");
    expect(summarizeIntegrity([{ type: "tab_hidden", detail: "away for 7s" }]).awaySeconds).toBe(7);
  });
});
