import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { ORGANIZER } from "./google-fixture";
import { API, CODE, ENTRIES_URL, load, meetCalls, PARTICIPANTS_URL, readyRoutes, REC, record, RECORDS_URL, resetMeet, TRANSCRIPTS_URL } from "./google-transcripts-fixture";

beforeEach(resetMeet);

describe("segments", () => {
  it("returns oldest first, relative to the conference start, with speaker names for every kind of participant", async () => {
    readyRoutes({
      [ENTRIES_URL]: () =>
        json(200, {
          transcriptEntries: [
            { participant: `${REC}/participants/phone`, text: "  Yes, I can.  ", startTime: "2027-01-10T02:01:30.500Z", endTime: "2027-01-10T02:01:33Z" },
            { participant: `${REC}/participants/rec`, text: "Tell me about yourself.", startTime: "2027-01-10T02:00:10Z", endTime: "2027-01-10T02:00:14Z" },
            { participant: `${REC}/participants/ghost`, text: "Who is this?", startTime: "2027-01-10T02:00:40Z" },
            { participant: `${REC}/participants/anon`, text: "I worked at Acme.", startTime: "2027-01-10T02:00:20Z", endTime: "2027-01-10T02:00:29Z" },
            { participant: `${REC}/participants/ghost`, text: "Hello again", startTime: "2027-01-10T02:00:50Z" },
            { participant: `${REC}/participants/rec`, text: "   ", startTime: "2027-01-10T02:00:55Z" },
          ],
        }),
      [PARTICIPANTS_URL]: () =>
        json(200, {
          participants: [
            { name: `${REC}/participants/rec`, signedinUser: { user: "users/1", displayName: "Rina Recruiter" } },
            { name: `${REC}/participants/anon`, anonymousUser: { displayName: "Dewi Lestari" } },
            { name: `${REC}/participants/phone`, phoneUser: { displayName: "+65 •••• 1234" } },
          ],
        }),
    });
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(result.startedAt).toEqual(new Date("2027-01-10T02:00:00Z"));
    expect(result.note).toBeUndefined();
    expect(result.segments).toEqual([
      { speaker: "Rina Recruiter", startMs: 10_000, endMs: 14_000, text: "Tell me about yourself." },
      { speaker: "Dewi Lestari", startMs: 20_000, endMs: 29_000, text: "I worked at Acme." },
      { speaker: "Speaker 1", startMs: 40_000, text: "Who is this?" },
      { speaker: "Speaker 1", startMs: 50_000, text: "Hello again" },
      { speaker: "+65 •••• 1234", startMs: 90_500, endMs: 93_000, text: "Yes, I can." },
    ]);
  });

  it("returns an empty list for a transcript without speech and skips the participants request", async () => {
    readyRoutes();
    expect(await (await load()).fetch(CODE, { organizerEmail: ORGANIZER })).toEqual({ segments: [], startedAt: new Date("2027-01-10T02:00:00Z") });
    expect(meetCalls().map((c) => c.url)).not.toContain(PARTICIPANTS_URL);
  });
});

describe("choosing among several conferences and transcripts", () => {
  const recName = (n: number) => `conferenceRecords/rec${n}`;
  const trName = (n: number, t: number) => `${recName(n)}/transcripts/tr${t}`;
  const starts: Record<number, string> = { 1: "2027-01-10T02:00:00Z", 2: "2027-01-12T02:00:00Z", 3: "2027-01-14T02:00:00Z" };

  /** Serves conference records rec1 to rec3, each with one finished transcript whose only line is "line from recN". */
  const manyRecords = () => {
    readyRoutes({
      [RECORDS_URL]: () => json(200, { conferenceRecords: [3, 1, 2].map((n) => record(recName(n), starts[n]!)) }),
      ...Object.fromEntries(
        [1, 2, 3].flatMap((n) => [
          [`${API}/${recName(n)}/transcripts?pageSize=100`, () => json(200, { transcripts: [{ name: trName(n, 1), state: "FILE_GENERATED", startTime: starts[n]! }] })],
          [`${API}/${trName(n, 1)}/entries?pageSize=100`, () => json(200, { transcriptEntries: [{ participant: "p", text: `line from rec${n}`, startTime: starts[n]! }] })],
          [`${API}/${recName(n)}/participants?pageSize=250`, () => json(200, { participants: [] })],
        ]),
      ),
    });
  };
  const textOf = (r: { segments: { text: string }[] }) => r.segments.map((s) => s.text);

  it("takes the conference closest to `near` and reports its start", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-11T20:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec2"]);
    expect(result.startedAt).toEqual(new Date(starts[2]!));
    expect(result.note).toBe("3 conferences used this meeting code; imported the one nearest the planned time.");
  });

  it("can pick an older conference than the newest when it is the nearer one", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T03:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec1"]);
    expect(result.startedAt).toEqual(new Date(starts[1]!));
  });

  it.each([[undefined], [null], [new Date(Number.NaN)]])("takes the newest conference without a usable `near` (%s)", async (near) => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near });
    expect(textOf(result)).toEqual(["line from rec3"]);
    expect(result.startedAt).toEqual(new Date(starts[3]!));
    expect(result.note).toBe("3 conferences used this meeting code; imported the newest.");
  });

  it("breaks an exact tie in favour of the later conference", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-11T02:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec2"]);
  });

  it("takes the transcript session closest to `near` within the chosen conference and notes it", async () => {
    const early = trName(1, 1);
    const late = trName(1, 2);
    readyRoutes({
      [TRANSCRIPTS_URL]: () =>
        json(200, {
          transcripts: [
            { name: early, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:00Z" },
            { name: late, state: "FILE_GENERATED", startTime: "2027-01-10T02:40:00Z" },
          ],
        }),
      [`${API}/${early}/entries?pageSize=100`]: () => json(200, { transcriptEntries: [{ participant: "p", text: "first part", startTime: "2027-01-10T02:00:30Z" }] }),
      [`${API}/${late}/entries?pageSize=100`]: () => json(200, { transcriptEntries: [{ participant: "p", text: "after restart", startTime: "2027-01-10T02:40:30Z" }] }),
    });
    const near = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T02:05:00Z") });
    expect(textOf(near)).toEqual(["first part"]);
    expect(near.note).toBe("2 transcripts in this conference; imported the one nearest the planned time.");
    expect(near.startedAt).toEqual(new Date("2027-01-10T02:00:00Z"));

    const newest = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(textOf(newest)).toEqual(["after restart"]);
    expect(newest.note).toBe("2 transcripts in this conference; imported the newest.");
  });

  it("sets no note when there is exactly one conference and one transcript", async () => {
    readyRoutes();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T02:00:00Z") });
    expect(result).not.toHaveProperty("note");
    expect(result.startedAt).toBeInstanceOf(Date);
  });

  it("keeps names, the code and transcript text out of the note", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(result.note).not.toMatch(/abc|rec\d|line from|conferenceRecords/);
  });
});
