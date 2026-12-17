/**
 * PENDING, NOT RUN: the name does not end in .test.ts, so vitest (include: tests/**\/*.test.ts) skips it.
 *
 * Fails if a source file outside the review loader reads the AI's band or weighted score straight from a
 * report. It would be red today in the pages uiux owns (listed in reports/p2-review.md) until they read
 * AI numbers only through getReviewView / comparison. When they have, rename this file to
 * p2-review-source-scan.test.ts. Modelled on tests/security/llm-injection.test.ts:126-131.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") || p.endsWith(".tsx") ? [p] : [];
  });

/** Where AI numbers legitimately come from. */
const PRODUCERS = ["src/lib/review/", "src/lib/comparison.ts", "src/lib/report/", "src/lib/db/schema.ts", "src/lib/db/tables/", "src/lib/retention.ts"];
/** Routes that select reports directly but gate what they emit through getReviewView. */
const GATED = ["src/app/api/candidates/[id]/export/", "src/app/dashboard/review/actions.ts" /* reads competency ids only */];
const LOADER_IMPORT = /from "@\/lib\/(review\/|comparison")/;

const sources = () =>
  walk(path.join(root, "src"))
    .map((f) => path.relative(root, f))
    .filter((f) => !PRODUCERS.some((a) => f.startsWith(a) || f === a))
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
      .filter(({ f }) => !GATED.some((g) => f.startsWith(g)))
      .filter(({ text }) => /\.from\(reports\)/.test(text))
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });
});
