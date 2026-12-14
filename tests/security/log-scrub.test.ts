// Wave 8: what the console scrubber (scrubLogArg / installLogScrubber in src/lib/log.ts) does with the shapes of
// errors a framework or library can hand to console.error. Output is rendered with util.inspect, which is what
// Node's console prints. Each case carries SECRET text in the statement's parameters; none may survive.
//   node_modules/.bin/vitest run tests/security/log-scrub.test.ts
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installLogScrubber, scrubLogArg } from "@/lib/log";

const SECRET = "SECRET-candidate-note-she-is-pregnant";
const dbError = () =>
  Object.assign(new Error(`Failed query: update "candidates" set "note" = ? where "id" = ? params: ${SECRET},abc123`), {
    query: 'update "candidates" set "note" = ? where "id" = ?',
    params: [SECRET, "abc123"],
    cause: Object.assign(new Error("SQLITE_CONSTRAINT: simulated"), { code: "SQLITE_CONSTRAINT" }),
  });
const shown = (v: unknown) => inspect(scrubLogArg(v), { depth: 6 });

afterEach(() => vi.restoreAllMocks());

describe("scrubLogArg leaves no statement parameters in what console prints", () => {
  it("a database error (message, params and query properties)", () => expect(shown(dbError())).not.toContain(SECRET));
  it("a string that quotes the failed statement", () => expect(shown(`Failed query: x\nparams: ${SECRET}`)).not.toContain(SECRET));
  it("an object holding the error: { error }", () => expect(shown({ error: dbError() })).not.toContain(SECRET));
  it("an array holding the error", () => expect(shown([dbError()])).not.toContain(SECRET));
  it("a different error that wraps the database error as its cause", () => expect(shown(new Error("action failed", { cause: dbError() }))).not.toContain(SECRET));
  it("an AggregateError holding the database error", () => expect(shown(new AggregateError([dbError()], "several failures"))).not.toContain(SECRET));
  it("an error whose params appear only in its stack", () => {
    const e = new Error("failed");
    e.stack = `Error: failed\n    at x (file.ts:1:1)\n  params: ${SECRET}`;
    expect(shown(e)).not.toContain(SECRET);
  });
  it("an installed console.error scrubs every argument it is given", () => {
    const seen: unknown[][] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => void seen.push(a);
    const holder = globalThis as unknown as { __interviewerLogScrubber?: boolean };
    delete holder.__interviewerLogScrubber;
    try {
      installLogScrubber();
      console.error("⨯", dbError(), { nested: dbError() });
    } finally {
      console.error = original;
    }
    expect(inspect(seen, { depth: 6 })).not.toContain(SECRET);
  });
  it("ordinary values pass through unchanged (nothing is lost for debugging)", () => {
    const plain = new Error("ordinary failure");
    expect(scrubLogArg(plain)).toBe(plain);
    expect(scrubLogArg("a normal line")).toBe("a normal line");
    expect(scrubLogArg(42)).toBe(42);
  });
});
