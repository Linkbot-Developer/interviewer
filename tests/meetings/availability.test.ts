import { describe, expect, it } from "vitest";
import { conflictsWith, suggestSlots } from "@/lib/meetings/availability";

const at = (iso: string) => new Date(iso);
const win = (a: string, b: string) => ({ start: at(a), end: at(b) });

describe("conflictsWith", () => {
  const busy = [win("2026-12-21T03:00:00Z", "2026-12-21T04:00:00Z"), win("2026-12-21T08:00:00Z", "2026-12-21T09:00:00Z")];

  it("finds the windows that overlap, earliest first, and nothing else", () => {
    expect(conflictsWith(busy, at("2026-12-21T03:30:00Z"), at("2026-12-21T04:30:00Z"))).toEqual([busy[0]]);
    expect(conflictsWith(busy, at("2026-12-21T02:00:00Z"), at("2026-12-21T10:00:00Z"))).toEqual(busy);
    expect(conflictsWith(busy, at("2026-12-21T05:00:00Z"), at("2026-12-21T06:00:00Z"))).toEqual([]);
  });

  it("does not count a window that only touches the edge", () => {
    expect(conflictsWith(busy, at("2026-12-21T04:00:00Z"), at("2026-12-21T05:00:00Z"))).toEqual([]);
    expect(conflictsWith(busy, at("2026-12-21T02:00:00Z"), at("2026-12-21T03:00:00Z"))).toEqual([]);
  });
});

describe("suggestSlots", () => {
  // Mon 21 Dec 2026, Singapore (UTC+8): working day 09:00 to 18:00 local is 01:00 to 10:00 UTC.
  const base = { days: 5, minutes: 35, timeZone: "Asia/Singapore", now: at("2026-12-21T00:00:00Z") };

  it("offers the first free half hour inside working hours, one per day, earliest first", () => {
    const slots = suggestSlots({ ...base, busy: [win("2026-12-21T01:00:00Z", "2026-12-21T03:00:00Z")], from: at("2026-12-21T01:00:00Z"), max: 3 });
    expect(slots.map((s) => s.toISOString())).toEqual(["2026-12-21T03:00:00.000Z", "2026-12-22T01:00:00.000Z", "2026-12-23T01:00:00.000Z"]);
  });

  it("never offers a slot that runs past the end of the working day", () => {
    // Busy until 17:00 local. A 35 minute slot at 17:00 ends 17:35, inside the day; one at 17:30 would not.
    const slots = suggestSlots({ ...base, busy: [win("2026-12-21T01:00:00Z", "2026-12-21T09:00:00Z")], from: at("2026-12-21T01:00:00Z"), max: 1 });
    expect(slots[0]!.toISOString()).toBe("2026-12-21T09:00:00.000Z");
    const late = suggestSlots({ ...base, busy: [win("2026-12-21T01:00:00Z", "2026-12-21T09:30:00Z")], from: at("2026-12-21T01:00:00Z"), max: 1 });
    expect(late[0]!.toISOString()).toBe("2026-12-22T01:00:00.000Z");
  });

  it("skips weekends in the recruiter's zone", () => {
    // Fri 25 Dec 2026 busy all day, so the next offer is Monday 28 Dec.
    const slots = suggestSlots({ ...base, now: at("2026-12-25T00:00:00Z"), busy: [win("2026-12-25T00:00:00Z", "2026-12-25T11:00:00Z")], from: at("2026-12-25T00:00:00Z"), days: 6, max: 1 });
    expect(slots[0]!.toISOString()).toBe("2026-12-28T01:00:00.000Z");
  });

  it("never suggests a time in the past", () => {
    const slots = suggestSlots({ ...base, now: at("2026-12-21T05:10:00Z"), busy: [], from: at("2026-12-21T01:00:00Z"), max: 1 });
    expect(slots[0]!.getTime()).toBeGreaterThanOrEqual(at("2026-12-21T05:10:00Z").getTime());
  });

  it("returns nothing for a zone it does not know", () => {
    expect(suggestSlots({ ...base, timeZone: "Not/AZone", busy: [], from: at("2026-12-21T01:00:00Z") })).toEqual([]);
  });

  it("returns nothing when no slot is free in the window", () => {
    expect(suggestSlots({ ...base, days: 2, busy: [win("2026-12-21T00:00:00Z", "2026-12-24T00:00:00Z")], from: at("2026-12-21T01:00:00Z") })).toEqual([]);
  });
});
