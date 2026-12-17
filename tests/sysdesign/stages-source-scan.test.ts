import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// design-v2 D4: one writer for decisions, application status, unlocks, the cancel cascade and later-stage sessions.
// This replaces the single-file assertion in tests/security/llm-injection.test.ts ("only the recruiter actions file writes
// candidate decisions"): that file now lists src/lib/stages/decide.ts as the only writer, and this file proves why.

const root = path.resolve(import.meta.dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
const src = walk(path.join(root, "src"));
const read = (f: string) => readFileSync(f, "utf8");

/** Files that may mention a protected column as a write, each with the reason. Everything else is a violation. */
// A drizzle write on a table: .update(T).set({ ...key... }) or .insert(T).values({ ...key... }), or raw SQL naming the column.
const dz = (table: string, key: string) => new RegExp(String.raw`\.(?:update|insert)\(${table}\)[\s\S]{0,60}?\.(?:set|values)\(\{[^}]*\b(?:${key})\b`);
const WRITERS: Record<string, { files: Record<string, string>; pattern: RegExp }> = {
  decision: {
    pattern: new RegExp(`${dz("candidates", "decision|decisionAt|decisionBy").source}|SET[^;\`]*\\bdecision(?:_at|_by)?\\s*=`),
    files: { "src/lib/stages/decide.ts": "the one decision writer" },
  },
  unlock: {
    pattern: new RegExp(`${dz("candidates", "unlockedAt|unlockedBy").source}|\\bunlocked_(?:at|by)\\s*=|\\bunlocked(?:At|By)\\s*:`),
    files: { "src/lib/stages/decide.ts": "gated stage creation records who unlocked it", "src/lib/retention-columns.ts": "the erasure ledger classifies the column; it writes nothing" },
  },
  applicationStatus: {
    pattern: /UPDATE applications SET status|\.update\(applications\)[\s\S]{0,80}\bstatus\s*:/,
    files: { "src/lib/stages/decide.ts": "application status follows decisions" },
  },
  cancel: {
    // calendar_events has its own cancelledAt; only the candidates table is protected.
    pattern: new RegExp(`${dz("candidates", "cancelledAt").source}|\\bSET\\s+cancelled_at\\s*=|\\bcancelled_at\\s*=\\s*\\$\\{`),
    files: {
      "src/lib/stages/decide.ts": "the cancel cascade of a reject, hold or close",
      "src/lib/stages/links.ts": "cancelSession: a recruiter cancels one stage (cancelStage); also clears a started session's cookie",
      "src/lib/retention.ts": "a meeting stage's transcript decline erases that stage and cancels the stages after it, in the same batch",
      "src/lib/retention-columns.ts": "the erasure ledger classifies the column; it writes nothing",
    },
  },
  // Fix round 1 (D): on a multi-stage application the date is the application's, written by recomputeRetention only. The files
  // below write a per-row date only for a single session (each guards it with `multi ? {} : {...}` or equivalent).
  purgeAfter: {
    pattern: /\bpurgeAfter\s*:\s*(?!null\b)|\bpurge_after\s*=\s*(?!NULL\b)/,
    files: {
      "src/lib/retention.ts": "recomputeRetention is the sole writer for multi-stage applications; erasure clears the column",
      "src/lib/retention-columns.ts": "the erasure ledger classifies the column; it writes nothing",
      "src/lib/erasure-sweep.ts": "clears the date on a tombstone",
      "src/lib/invite.ts": "creates a single session with link expiry + retention (today's rule)",
      "src/lib/stages/invite-applicant.ts": "sets the one application date when it creates the application and its sessions",
      "src/lib/stages/decide.ts": "a new stage copies its application's date in the insert",
      "src/lib/interview/session.ts": "finalize: single-session rule only (multi-stage skips it and calls recomputeRetention)",
      "src/lib/meetings/import.ts": "import: single-session rule only (multi-stage skips it and calls recomputeRetention)",
      "src/app/dashboard/actions.ts": "regenerate / reopen: single-session rule only; the retention-change path writes the one new date",
      "src/app/dashboard/timing-actions.ts": "updateInviteTimingAction: single-session rule only (it refuses a staged invite); the date moves with the new link expiry",
    },
  },
  // A patch built elsewhere (`const patch = { decision: ... }; db.update(candidates).set(patch)`), a call, or a spread cannot be
  // read by the key rules above, so on these two tables only an object literal of plain keys is accepted outside the allow-list.
  dynamicPatch: {
    pattern: /\.(?:update|insert)\((?:candidates|applications)\)\s*\.(?:set|values)\(\s*(?:(?!\{)[^\s)]|\{\s*\.\.\.)/,
    files: {
      "src/lib/stages/decide.ts": "builds its own guarded statements",
      "src/lib/retention.ts": "erasure writes the tombstone built from the column ledger (retention-columns.ts), which is tested column by column",
      "src/lib/stages/invite-applicant.ts": "batch creator: inserts the application and its sessions from rows built in one function out of validated input (decision, unlock and cancel columns are never in them)",
      "src/lib/erasure-sweep.ts": "the sweep tombstones a session created after its application's erasure, with the same ledger-built tombstone",
      "src/app/dashboard/invites/actions.ts": "adjustInvite: a ternary between two literals whose only keys are timeFactor and allowText",
    },
  },
  laterStage: {
    pattern: /\.insert\(candidates\)[\s\S]{0,60}?\.values\(\{[^}]*\bstageIndex\s*:\s*(?!0\b)[^,}\s]|INSERT INTO candidates/,
    files: {
      "src/lib/stages/decide.ts": "creates stage N+1 on Advance",
      "src/lib/stages/invite-applicant.ts": "scheduled mode creates every stage at invite time (design-v2 D9), in one batch",
      "src/lib/retention-columns.ts": "the erasure ledger classifies the column; it writes nothing",
    },
  },
};

const isWrite = (s: string) => /\.set\(|\.values\(|UPDATE |INSERT /.test(s);

/** Violations in one file of sources, per rule: files that match a rule's pattern and write, but are not on its allow-list. */
function violations(files: Array<{ file: string; text: string }>): string[] {
  const out: string[] = [];
  for (const [rule, { files: allowed, pattern }] of Object.entries(WRITERS)) {
    for (const { file, text } of files) {
      if (file === "src/lib/db/schema.ts" || file.startsWith("src/lib/db/tables/") || allowed[file]) continue;
      if (pattern.test(text) && isWrite(text)) out.push(`${rule}: ${file}`);
    }
  }
  return out;
}

describe("only the allow-listed files write the protected columns", () => {
  it("the real tree has no violation", () => {
    expect(violations(src.map((f) => ({ file: rel(f), text: read(f) })))).toEqual([]);
  });
  it("planting a write in an ordinary file is caught (mutation test)", () => {
    const real = src.map((f) => ({ file: rel(f), text: read(f) }));
    const plant = (file: string, add: string) => {
      expect(real.some((f) => f.file === file), `${file} exists`).toBe(true);
      return real.map((f) => (f.file === file ? { ...f, text: `${f.text}\n${add}\n` } : f));
    };
    expect(violations(plant("src/lib/report/generate.ts", "await db.update(candidates).set({ decision: 'reject', decisionAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ unlockedAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.run(sql`UPDATE applications SET status = 'rejected'`);")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ cancelledAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.insert(candidates).values({ stageIndex: 2 });")).length).toBeGreaterThan(0);
    // a prebuilt patch object, a spread and a built row are caught on both tables
    const patchInDecisionPatch = "const patch = { decision: 'reject' };\nawait db.update(candidates).set(patch);";
    expect(violations(plant("src/lib/interview/session.ts", patchInDecisionPatch))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ ...patch });"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db\n  .update(applications)\n  .set(patch);"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.insert(candidates).values(row);"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set(buildPatch());"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    // a per-row retention date written outside the allow-list is caught
    expect(violations(plant("src/lib/report/generate.ts", "await db.update(candidates).set({ purgeAfter: new Date() });"))).toContain("purgeAfter: src/lib/report/generate.ts");
    expect(violations(plant("src/lib/report/generate.ts", "await db.run(sql`UPDATE candidates SET purge_after = 5`);"))).toContain("purgeAfter: src/lib/report/generate.ts");
    // a plain object literal with harmless keys is fine
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ note: 'x' });"))).toEqual([]);
    // an allow-listed file is not flagged for its own rule
    expect(violations(plant("src/lib/stages/decide.ts", "await db.update(candidates).set({ decision: 'hold' });"))).toEqual([]);
  });
});

/** Inside decide.ts: only these tables and these keys may be written, and never through .values() (inserts are raw and guarded). */
const DECIDE_SET_KEYS = new Set(["decision", "decisionAt", "decisionBy"]);
const DECIDE_TABLES = new Set(["applications", "candidates"]);
function scanDecide(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.set\(\{([^}]*)\}\)/g)) {
    for (const key of m[1]!.split(",").map((k) => k.trim().split(":")[0]!.trim()).filter(Boolean)) if (!DECIDE_SET_KEYS.has(key)) out.push(`set key ${key}`);
  }
  if (/\.values\(/.test(text)) out.push("uses .values()");
  for (const m of text.matchAll(/(?:UPDATE|INSERT INTO)\s+([a-z_]+)/g)) if (!DECIDE_TABLES.has(m[1]!)) out.push(`writes table ${m[1]}`);
  for (const m of text.matchAll(/\.(?:update|delete|insert)\((\w+)\)/g)) if (!DECIDE_TABLES.has(m[1]!)) out.push(`drizzle write on ${m[1]}`);
  if (/\bDELETE FROM\b|\.delete\(/.test(text)) out.push("deletes rows");
  return out;
}

describe("inside decide.ts", () => {
  const decideText = read(path.join(root, "src/lib/stages/decide.ts"));
  it("writes only decision columns through drizzle, only applications and candidates through SQL, and never deletes", () => {
    expect(scanDecide(decideText)).toEqual([]);
  });
  it("planted writes are caught (mutation test)", () => {
    expect(scanDecide(`${decideText}\ndb.update(candidates).set({ note: "x" });`)).toContain("set key note");
    expect(scanDecide(`${decideText}\ndb.run(sql\`UPDATE reports SET x = 1\`);`)).toContain("writes table reports");
    expect(scanDecide(`${decideText}\ndb.insert(candidates).values({});`)).toContain("uses .values()");
    expect(scanDecide(`${decideText}\ndb.delete(turns);`)).toContain("deletes rows");
    expect(scanDecide(`${decideText}\ndb.update(reports).set({ decision: 1 });`)).toContain("drizzle write on reports");
  });
});

describe("import graph", () => {
  const under = (dir: RegExp) => src.filter((f) => dir.test(rel(f)));
  it("nothing under src/lib/interview or src/lib/report imports stages/decide", () => {
    for (const f of under(/^src\/lib\/(interview|report)\//)) expect(/stages\/decide/.test(read(f)), rel(f)).toBe(false);
  });
  it("the AI, meeting-import and review paths never import stages/decide either", () => {
    for (const f of under(/^src\/(lib\/(meetings|review|llm|ai)|app\/api)\//)) expect(/stages\/decide/.test(read(f)), rel(f)).toBe(false);
  });
  it("nothing under src/lib/stages or src/app/dashboard/stages reads the AI band or the weighted score", () => {
    for (const f of under(/^src\/(lib\/stages|app\/dashboard\/stages)\//)) {
      const text = read(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(/\bweightedScore\b|\breport\.band\b|\.band\b|\bband\s*:/.test(text), rel(f)).toBe(false);
    }
  });
  it("the import-graph check itself fires (mutation test)", () => {
    expect(/stages\/decide/.test('import { decide } from "@/lib/stages/decide";')).toBe(true);
    expect(/\bweightedScore\b|\breport\.band\b|\.band\b|\bband\s*:/.test("const x = report.band;")).toBe(true);
  });
});
