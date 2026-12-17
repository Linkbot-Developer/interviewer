import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SKIP = new Set(["src/app/dashboard/actions.ts"]);
const FORBIDDEN = /score|timeFactor|time_factor|extra time|allowText|typed answers? (?:allowed|disallowed)/i;

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
  });

/** Text of every `audit(` call: from the call to its matching close parenthesis. */
function auditCalls(source: string): string[] {
  const calls: string[] = [];
  const re = /\baudit\(/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < source.length; i++) {
      if (source[i] === "(") depth++;
      else if (source[i] === ")" && --depth === 0) break;
    }
    calls.push(source.slice(m.index, i + 1));
  }
  return calls;
}

const badDetail = (call: string) => {
  const at = call.indexOf("detail:");
  return at >= 0 && FORBIDDEN.test(call.slice(at));
};

describe("audit details carry no score or adjustment value", () => {
  it("the scanner flags a bad call and passes a clean one", () => {
    expect(badDetail('audit(db, { actor: a, action: "x", detail: `extra time: ${n}%` })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: `score ${s}` })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: "typed answers allowed" })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "invite_adjusted", candidateId: id })')).toBe(false);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: provider })')).toBe(false);
  });

  it("no sysdesign-owned audit call puts such a value in its detail", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const offenders: string[] = [];
    let seen = 0;
    for (const file of walk(path.join(root, "src"))) {
      const rel = path.relative(root, file);
      if (SKIP.has(rel)) continue;
      for (const call of auditCalls(readFileSync(file, "utf8"))) {
        if (call.includes("db: Db")) continue;
        seen++;
        if (badDetail(call)) offenders.push(`${rel}: ${call.slice(0, 120)}`);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });
});
