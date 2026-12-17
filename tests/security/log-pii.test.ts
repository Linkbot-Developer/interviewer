// logError must not write the bound parameters that Drizzle puts into a failed query's message.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { seedJob } from "../helpers/app-db";

afterEach(() => vi.restoreAllMocks());

const t0 = new Date();

/** Opens a database with job "job1" and one candidate per [id, tokenHash] pair. */
async function dbWithCandidates(rows: readonly (readonly [string, string])[]): Promise<Db> {
  const db = await openDb(":memory:");
  await seedJob(db, { at: t0 });
  for (const [id, tokenHash] of rows) await db.insert(candidates).values({ id, jobId: "job1", name: "N", email: "e@x.co", tokenHash, tokenExpiresAt: t0, createdAt: t0 });
  return db;
}

/** Returns the error the query throws. */
async function driverError(query: () => PromiseLike<unknown>): Promise<unknown> {
  let error: unknown;
  try {
    await query();
  } catch (e) {
    error = e;
  }
  expect(error, "the driver error was not produced").toBeTruthy();
  return error;
}

/** Returns what logError writes to console.error. */
function logged(scope: string, error: unknown): string {
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(String(l)));
  logError(scope, error);
  return lines.join("\n");
}

describe("logError does not write bound query parameters (candidate text) to the log", () => {
  it("a failed INSERT of a candidate row", async () => {
    const db = await dbWithCandidates([["c", "h"]]);
    const error = await driverError(() =>
      db.insert(candidates).values({ id: "c2", jobId: "job1", name: "Pat Candidate-Name", email: "pat.private@example.com", tokenHash: "h", tokenExpiresAt: t0, createdAt: t0, note: "NOTE-SECRET reviewer says candidate mentioned a health condition" }),
    );
    const out = logged("test", error);
    expect(out).not.toContain("NOTE-SECRET");
    expect(out).not.toContain("pat.private@example.com");
    expect(out).not.toContain("Pat Candidate-Name");
  });

  it("a failed UPDATE of a candidate note (short statement: every parameter fits inside the 200-character slice)", async () => {
    const db = await dbWithCandidates([["c1", "h1"], ["c2", "h2"]]);
    const error = await driverError(() => db.update(candidates).set({ note: "NOTE-SECRET she is pregnant", tokenHash: "h1" }).where(eq(candidates.id, "c2")));
    expect(logged("saveNote", error)).not.toContain("NOTE-SECRET");
  });
});
