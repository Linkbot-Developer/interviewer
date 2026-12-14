// Attack list item 9: candidate PII in server logs. Drizzle puts the bound parameters into the message of a
// failed query ("Failed query: ... params: <values>"). logError() writes the message, so a failing UPDATE/INSERT
// on a candidate row can write candidate text (notes, answers, names) to stdout.
//   npx vitest run tests/security/log-pii.test.ts
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { logError } from "@/lib/log";

afterEach(() => vi.restoreAllMocks());

describe("logError does not write bound query parameters (candidate text) to the log", () => {
  it("a failed INSERT of a candidate row", async () => {
    const db = await openDb(":memory:");
    const t0 = new Date();
    const ji = { title: "T", description: "d", seniority: "Senior", lengthMinutes: 15 };
    await db.insert(jobs).values({ id: "j", ...ji, language: "en-US", status: "published", guide: templateGuide(ji), createdAt: t0, updatedAt: t0 });
    await db.insert(candidates).values({ id: "c", jobId: "j", name: "N", email: "e@x.co", tokenHash: "h", tokenExpiresAt: t0, createdAt: t0 });
    // second row with the same unique token hash forces a driver error that carries the text as parameters
    let error: unknown;
    try {
      await db.insert(candidates).values({ id: "c2", jobId: "j", name: "Pat Candidate-Name", email: "pat.private@example.com", tokenHash: "h", tokenExpiresAt: t0, createdAt: t0, note: "NOTE-SECRET reviewer says candidate mentioned a health condition" });
    } catch (e) {
      error = e;
    }
    expect(error, "the driver error was not produced").toBeTruthy();
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(String(l)));
    logError("test", error);
    const out = lines.join("\n");
    expect(out).not.toContain("NOTE-SECRET");
    expect(out).not.toContain("pat.private@example.com");
    expect(out).not.toContain("Pat Candidate-Name");
  });

  it("a failed UPDATE of a candidate note (short statement: every parameter fits inside the 200-character slice)", async () => {
    const db = await openDb(":memory:");
    const t0 = new Date();
    const ji = { title: "T", description: "d", seniority: "Senior", lengthMinutes: 15 };
    await db.insert(jobs).values({ id: "j", ...ji, language: "en-US", status: "published", guide: templateGuide(ji), createdAt: t0, updatedAt: t0 });
    for (const [id, h] of [["c1", "h1"], ["c2", "h2"]] as const) await db.insert(candidates).values({ id, jobId: "j", name: "N", email: "e@x.co", tokenHash: h, tokenExpiresAt: t0, createdAt: t0 });
    let error: unknown;
    try {
      await db.update(candidates).set({ note: "NOTE-SECRET she is pregnant" , tokenHash: "h1" }).where(eq(candidates.id, "c2"));
    } catch (e) {
      error = e;
    }
    expect(error, "the driver error was not produced").toBeTruthy();
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(String(l)));
    logError("saveNote", error);
    expect(lines.join("\n")).not.toContain("NOTE-SECRET");
  });
});
