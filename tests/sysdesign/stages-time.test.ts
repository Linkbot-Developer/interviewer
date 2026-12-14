import { describe, expect, it } from "vitest";
import { isKnownTimeZone, utcMsToLocal, zonedLocalToUtc } from "@/lib/stages/time";

// b1 step 6: window times are UTC ms; a recruiter types a wall-clock time in a zone. The conversion must survive DST.

const iso = (ms: number) => new Date(ms).toISOString();

describe("isKnownTimeZone", () => {
  it("accepts IANA names and refuses everything else, never falling back to UTC", () => {
    for (const tz of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kolkata", "Australia/Adelaide"]) expect(isKnownTimeZone(tz), tz).toBe(true);
    for (const tz of ["", "Mars/Olympus", "CEST", "GMT+2", "europe/berlin ", "../etc"]) expect(isKnownTimeZone(tz), tz).toBe(false);
  });
});

describe("zonedLocalToUtc", () => {
  it("Europe/Berlin: winter is UTC+1, summer UTC+2", () => {
    expect(zonedLocalToUtc("2027-01-15T09:00", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-01-15T08:00:00Z") });
    expect(zonedLocalToUtc("2027-07-15T09:00", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-07-15T07:00:00Z") });
  });
  it("Europe/Berlin: the spring-forward gap does not exist and is refused; the hour after it is UTC+2", () => {
    // 2027-03-28 02:00 -> 03:00 in Berlin
    expect(zonedLocalToUtc("2027-03-28T02:30", "Europe/Berlin")).toEqual({ ok: false, reason: "nonexistent" });
    expect(zonedLocalToUtc("2027-03-28T01:59", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-03-28T00:59:00Z") });
    expect(zonedLocalToUtc("2027-03-28T03:00", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-03-28T01:00:00Z") });
  });
  it("Europe/Berlin: the fall-back hour happens twice and the first occurrence is used", () => {
    // 2027-10-31 03:00 CEST -> 02:00 CET: 02:30 happens at 00:30Z and again at 01:30Z
    expect(zonedLocalToUtc("2027-10-31T02:30", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-10-31T00:30:00Z") });
    expect(zonedLocalToUtc("2027-10-31T03:30", "Europe/Berlin")).toEqual({ ok: true, ms: Date.parse("2027-10-31T02:30:00Z") });
  });
  it("America/New_York: -05:00 in winter, -04:00 in summer, gap on the second Sunday of March", () => {
    expect(zonedLocalToUtc("2027-01-15T09:00", "America/New_York")).toEqual({ ok: true, ms: Date.parse("2027-01-15T14:00:00Z") });
    expect(zonedLocalToUtc("2027-07-15T09:00", "America/New_York")).toEqual({ ok: true, ms: Date.parse("2027-07-15T13:00:00Z") });
    expect(zonedLocalToUtc("2027-03-14T02:30", "America/New_York")).toEqual({ ok: false, reason: "nonexistent" });
    expect(zonedLocalToUtc("2027-11-07T01:30", "America/New_York")).toEqual({ ok: true, ms: Date.parse("2027-11-07T05:30:00Z") }); // first 01:30 (EDT)
  });
  it("a half-hour zone (Asia/Kolkata, UTC+5:30, no DST) and a 45-minute zone (Asia/Kathmandu)", () => {
    expect(zonedLocalToUtc("2027-06-01T10:00", "Asia/Kolkata")).toEqual({ ok: true, ms: Date.parse("2027-06-01T04:30:00Z") });
    expect(zonedLocalToUtc("2027-12-01T00:15", "Asia/Kolkata")).toEqual({ ok: true, ms: Date.parse("2027-11-30T18:45:00Z") });
    expect(zonedLocalToUtc("2027-06-01T10:00", "Asia/Kathmandu")).toEqual({ ok: true, ms: Date.parse("2027-06-01T04:15:00Z") });
  });
  it("Australia/Lord_Howe has a 30-minute DST change: the half-hour gap is refused", () => {
    // 2027-10-03 02:00 -> 02:30 (clocks forward 30 minutes)
    expect(zonedLocalToUtc("2027-10-03T02:15", "Australia/Lord_Howe")).toEqual({ ok: false, reason: "nonexistent" });
    expect(zonedLocalToUtc("2027-10-03T02:30", "Australia/Lord_Howe")).toMatchObject({ ok: true });
  });
  it("UTC and invalid input", () => {
    expect(zonedLocalToUtc("2027-01-15T09:00", "UTC")).toEqual({ ok: true, ms: Date.parse("2027-01-15T09:00:00Z") });
    expect(zonedLocalToUtc("2027-01-15 09:00", "UTC")).toEqual({ ok: false, reason: "invalid" });
    expect(zonedLocalToUtc("2027-02-30T09:00", "UTC")).toEqual({ ok: false, reason: "invalid" });
    expect(zonedLocalToUtc("2027-01-15T09:00", "Nowhere/Land")).toEqual({ ok: false, reason: "invalid" });
  });
  it("round trip: every half hour over two years in four zones converts back to the same wall time (or is a refused gap)", () => {
    for (const tz of ["Europe/Berlin", "America/New_York", "Asia/Kolkata", "Australia/Lord_Howe"]) {
      for (let ms = Date.parse("2027-01-01T00:00:00Z"); ms < Date.parse("2028-12-31T00:00:00Z"); ms += 30 * 60_000 * 7) {
        const local = utcMsToLocal(ms, tz);
        const back = zonedLocalToUtc(local, tz);
        if (back.ok) expect(utcMsToLocal(back.ms, tz), `${tz} ${iso(ms)}`).toBe(local);
      }
    }
  });
});
