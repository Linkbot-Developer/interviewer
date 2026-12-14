import { describe, expect, it } from "vitest";
import { quoteLabel, quoteCounts } from "@/components/jobs/compare-cells";

describe("quoteCounts", () => {
  it("counts quotes found word for word apart from those that were not", () => {
    expect(quoteCounts([{ quote: "a", verified: true, turnSeq: 1 }, { quote: "b", verified: false, turnSeq: null }, { quote: "c", verified: true, turnSeq: 3 }])).toEqual({ verified: 2, unverified: 1 });
    expect(quoteCounts([])).toEqual({ verified: 0, unverified: 0 });
  });
});

describe("quoteLabel", () => {
  it("says what the count is, in words", () => {
    expect(quoteLabel({ verified: 2, unverified: 0 })).toBe("2 quotes");
    expect(quoteLabel({ verified: 1, unverified: 0 })).toBe("1 quote");
    expect(quoteLabel({ verified: 0, unverified: 0 })).toBe("No quotes");
  });

  it("never lets an unverified quote read as evidence", () => {
    expect(quoteLabel({ verified: 0, unverified: 1 })).toBe("1 quote, not found word for word");
    expect(quoteLabel({ verified: 2, unverified: 1 })).toBe("2 quotes, 1 not found word for word");
  });
});
