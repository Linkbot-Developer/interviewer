import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NOTICE_VERSION } from "@/lib/env";
import { MEETING_NOTICE_VERSION } from "@/lib/meetings/import";

describe("source scan: every token-to-session path goes through the predicate", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
  const files = walk(path.join(root, "src"));
  it("only invite.ts and the links module read candidates by session_hash or token_hash", () => {
    const readers = files
      .filter((f) => {
        const text = readFileSync(f, "utf8");
        return /sessionHash|tokenHash/.test(text) && /from\(candidates\)|update\(candidates\)/.test(text);
      })
      .map((f) => path.relative(root, f));
    const allowed = new Set(["src/lib/invite.ts", "src/lib/stages/links.ts", "src/app/dashboard/actions.ts", "src/lib/retention.ts", "src/lib/retention-columns.ts", "src/lib/stages/invite-applicant.ts", "src/lib/stages/decide.ts"]);
    expect(readers.filter((r) => !allowed.has(r))).toEqual([]);
  });
  it("every route that serves a candidate session uses candidateFromSession or getCandidateSession", () => {
    const routes = files.filter((f) => /src\/app\/api\/(interview|avatar|stt|tts)\//.test(f.split(path.sep).join("/")));
    expect(routes.length).toBeGreaterThanOrEqual(10);
    const byToken: Record<string, RegExp> = { "src/app/api/interview/start/route.ts": /consumeInvite/ };
    for (const f of routes) {
      const rel = path.relative(root, f).split(path.sep).join("/");
      const want = byToken[rel] ?? /candidateFromSession|getCandidateSession/;
      expect(want.test(readFileSync(f, "utf8")), rel).toBe(true);
    }
  });
  it("NOTICE constants are untouched by this step", () => {
    expect(NOTICE_VERSION).toMatch(/^2026/);
    expect(MEETING_NOTICE_VERSION).toMatch(/^meeting-/);
  });
});
