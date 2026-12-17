// Not run: vitest only collects *.test.ts. Checks that no source file outside the review loader reads the AI's band or
// weighted score straight from a report, or selects the reports table.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") || p.endsWith(".tsx") ? [p] : [];
  });

const AI_NUMBER_SOURCES = ["src/lib/review/", "src/lib/comparison.ts", "src/lib/report/", "src/lib/db/schema.ts", "src/lib/db/tables/", "src/lib/retention.ts"];
const ROUTES_GATED_BY_REVIEW_VIEW = ["src/app/api/candidates/[id]/export/", "src/app/dashboard/review/actions.ts"];
const LOADER_IMPORT = /from "@\/lib\/(review\/|comparison")/;

const sources = () =>
  walk(path.join(root, "src"))
    .map((f) => path.relative(root, f))
    .filter((f) => !AI_NUMBER_SOURCES.some((a) => f.startsWith(a) || f === a))
    .map((f) => ({ f, text: readFileSync(path.join(root, f), "utf8") }));

describe("only the review loader hands out AI numbers", () => {
  it("no file reads .weightedScore or report.band unless it gets the report from the loader", () => {
    const offenders = sources()
      .filter(({ text }) => /\.weightedScore\b|\breport\??\.band\b|\.report\.band\b/.test(text))
      .filter(({ text }) => !LOADER_IMPORT.test(text))
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });

  it("no page or route selects the reports table directly", () => {
    const offenders = sources()
      .filter(({ f }) => !ROUTES_GATED_BY_REVIEW_VIEW.some((g) => f.startsWith(g)))
      .filter(({ text }) => /\.from\(reports\)/.test(text))
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });
});
