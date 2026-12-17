import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
const read = (f: string) => readFileSync(f, "utf8");
const sources = walk(path.join(root, "src")).map((f) => ({ file: rel(f), text: read(f) }));

/** Matches a drizzle insert or update on `table` whose literal object names one of `key`. */
const dz = (table: string, key: string) => new RegExp(String.raw`\.(?:update|insert)\(${table}\)[\s\S]{0,60}?\.(?:set|values)\(\{[^}]*\b(?:${key})\b`);
const WRITERS: Record<string, { files: string[]; pattern: RegExp }> = {
  decision: {
    pattern: new RegExp(`${dz("candidates", "decision|decisionAt|decisionBy").source}|SET[^;\`]*\\bdecision(?:_at|_by)?\\s*=`),
    files: ["src/lib/stages/decide.ts"],
  },
  unlock: {
    pattern: new RegExp(`${dz("candidates", "unlockedAt|unlockedBy").source}|\\bunlocked_(?:at|by)\\s*=|\\bunlocked(?:At|By)\\s*:`),
    files: ["src/lib/stages/decide.ts", "src/lib/retention-columns.ts"],
  },
  applicationStatus: {
    pattern: /UPDATE applications SET status|\.update\(applications\)[\s\S]{0,80}\bstatus\s*:/,
    files: ["src/lib/stages/decide.ts"],
  },
  cancel: {
    pattern: new RegExp(`${dz("candidates", "cancelledAt").source}|\\bSET\\s+cancelled_at\\s*=|\\bcancelled_at\\s*=\\s*\\$\\{`),
    files: ["src/lib/stages/decide.ts", "src/lib/stages/links.ts", "src/lib/retention.ts", "src/lib/retention-columns.ts"],
  },
  purgeAfter: {
    pattern: /\bpurgeAfter\s*:\s*(?!null\b)|\bpurge_after\s*=\s*(?!NULL\b)/,
    files: [
      "src/lib/retention.ts",
      "src/lib/retention-columns.ts",
      "src/lib/erasure-sweep.ts",
      "src/lib/invite.ts",
      "src/lib/stages/invite-applicant.ts",
      "src/lib/stages/decide.ts",
      "src/lib/interview/session.ts",
      "src/lib/meetings/import.ts",
      "src/app/dashboard/actions.ts",
      "src/app/dashboard/timing-actions.ts",
    ],
  },
  dynamicPatch: {
    pattern: /\.(?:update|insert)\((?:candidates|applications)\)\s*\.(?:set|values)\(\s*(?:(?!\{)[^\s)]|\{\s*\.\.\.)/,
    files: ["src/lib/stages/decide.ts", "src/lib/retention.ts", "src/lib/stages/invite-applicant.ts", "src/lib/erasure-sweep.ts", "src/app/dashboard/invites/actions.ts"],
  },
  laterStage: {
    pattern: /\.insert\(candidates\)[\s\S]{0,60}?\.values\(\{[^}]*\bstageIndex\s*:\s*(?!0\b)[^,}\s]|INSERT INTO candidates/,
    files: ["src/lib/stages/decide.ts", "src/lib/stages/invite-applicant.ts", "src/lib/retention-columns.ts"],
  },
};

const isWrite = (s: string) => /\.set\(|\.values\(|UPDATE |INSERT /.test(s);

/** "rule: file" for each source that writes a rule's protected column but is not on that rule's allow-list. */
function violations(files: Array<{ file: string; text: string }>): string[] {
  const out: string[] = [];
  for (const [rule, { files: allowed, pattern }] of Object.entries(WRITERS)) {
    for (const { file, text } of files) {
      if (file === "src/lib/db/schema.ts" || file.startsWith("src/lib/db/tables/") || allowed.includes(file)) continue;
      if (pattern.test(text) && isWrite(text)) out.push(`${rule}: ${file}`);
    }
  }
  return out;
}

describe("only the allow-listed files write the protected columns", () => {
  it("the real tree has no violation", () => {
    expect(violations(sources)).toEqual([]);
  });
  it("planting a write in an ordinary file is caught (mutation test)", () => {
    const plant = (file: string, add: string) => {
      expect(sources.some((f) => f.file === file), `${file} exists`).toBe(true);
      return sources.map((f) => (f.file === file ? { ...f, text: `${f.text}\n${add}\n` } : f));
    };
    expect(violations(plant("src/lib/report/generate.ts", "await db.update(candidates).set({ decision: 'reject', decisionAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ unlockedAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.run(sql`UPDATE applications SET status = 'rejected'`);")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ cancelledAt: new Date() });")).length).toBeGreaterThan(0);
    expect(violations(plant("src/lib/interview/session.ts", "await db.insert(candidates).values({ stageIndex: 2 });")).length).toBeGreaterThan(0);
    const patchInDecisionPatch = "const patch = { decision: 'reject' };\nawait db.update(candidates).set(patch);";
    expect(violations(plant("src/lib/interview/session.ts", patchInDecisionPatch))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ ...patch });"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db\n  .update(applications)\n  .set(patch);"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.insert(candidates).values(row);"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set(buildPatch());"))).toContain("dynamicPatch: src/lib/interview/session.ts");
    expect(violations(plant("src/lib/report/generate.ts", "await db.update(candidates).set({ purgeAfter: new Date() });"))).toContain("purgeAfter: src/lib/report/generate.ts");
    expect(violations(plant("src/lib/report/generate.ts", "await db.run(sql`UPDATE candidates SET purge_after = 5`);"))).toContain("purgeAfter: src/lib/report/generate.ts");
    expect(violations(plant("src/lib/interview/session.ts", "await db.update(candidates).set({ note: 'x' });"))).toEqual([]);
    expect(violations(plant("src/lib/stages/decide.ts", "await db.update(candidates).set({ decision: 'hold' });"))).toEqual([]);
  });
});

const DECIDE_SET_KEYS = new Set(["decision", "decisionAt", "decisionBy"]);
const DECIDE_TABLES = new Set(["applications", "candidates"]);
/** Each write in decide.ts outside the decision keys of applications and candidates, plus any .values() or delete. */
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

const READS_BAND = /\bweightedScore\b|\breport\.band\b|\.band\b|\bband\s*:/;

describe("import graph", () => {
  const under = (dir: RegExp) => sources.filter((f) => dir.test(f.file));
  it("nothing under src/lib/interview or src/lib/report imports stages/decide", () => {
    for (const f of under(/^src\/lib\/(interview|report)\//)) expect(/stages\/decide/.test(f.text), f.file).toBe(false);
  });
  it("the AI, meeting-import and review paths never import stages/decide either", () => {
    for (const f of under(/^src\/(lib\/(meetings|review|llm|ai)|app\/api)\//)) expect(/stages\/decide/.test(f.text), f.file).toBe(false);
  });
  it("nothing under src/lib/stages or src/app/dashboard/stages reads the AI band or the weighted score", () => {
    for (const f of under(/^src\/(lib\/stages|app\/dashboard\/stages)\//)) {
      const code = f.text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(READS_BAND.test(code), f.file).toBe(false);
    }
  });
  it("the import-graph check itself fires (mutation test)", () => {
    expect(/stages\/decide/.test('import { decide } from "@/lib/stages/decide";')).toBe(true);
    expect(READS_BAND.test("const x = report.band;")).toBe(true);
  });
});
