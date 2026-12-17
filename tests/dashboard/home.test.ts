// The dashboard home's words and pieces, rendered to HTML: what the recruiter reads for a given set of figures.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComingUpList } from "@/components/dashboard/coming-up";
import { JobsTable } from "@/components/dashboard/jobs-table";
import { DailyChart, Figures, Funnel } from "@/components/dashboard/pipeline";
import { axisTop, countDelta, durationDelta, durationText, rateDelta, sinceText, todayText, whenText } from "@/components/dashboard/words";
import { periodWindow, type JobHealth, type Pipeline, type Throughput } from "@/lib/dashboard/stats";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2026, 11, 17, 10, 0, 0);
const t = now.getTime();
const text = (el: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(el)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("the figures in words", () => {
  it("compares a count with the period before, and says so when the period before had none", () => {
    expect(countDelta(12, 8, 30)).toBe("4 more than the 30 days before");
    expect(countDelta(3, 5, 7)).toBe("2 fewer than the 7 days before");
    expect(countDelta(4, 4, 7)).toBe("Same as the 7 days before");
    expect(countDelta(172, 0, 90)).toBe("None in the 90 days before");
    expect(countDelta(0, 0, 90)).toBe("Same as the 90 days before");
  });

  it("compares rates in points and times as faster or slower, and has no comparison without a figure", () => {
    expect(rateDelta(0.86, 0.73, 30)).toBe("13 points higher than the 30 days before");
    expect(rateDelta(0.5, 0.51, 30)).toBe("1 point lower than the 30 days before");
    expect(rateDelta(0.9, null, 30)).toBe("No figure for the 30 days before");
    expect(durationDelta(25 * HOUR, 30 * HOUR, 30)).toBe("5 hours faster than the 30 days before");
    expect(durationDelta(25 * HOUR, 25.5 * HOUR, 30)).toBe("About the same as the 30 days before");
  });

  it("writes durations, coming times and past days as people say them", () => {
    expect(durationText(20 * 60_000)).toBe("Under 1 hour");
    expect(durationText(28 * HOUR)).toBe("28 hours");
    expect(durationText(2.5 * DAY)).toBe("2.5 days");
    expect(durationText(12.4 * DAY)).toBe("12 days");
    expect(whenText(new Date(2026, 11, 17, 14, 0).getTime(), t)).toMatch(/^Today, 14:00/);
    expect(whenText(new Date(2026, 11, 18, 9, 30).getTime(), t)).toMatch(/^Tomorrow, 09:30/);
    expect(sinceText(t - 2 * HOUR, t)).toBe("Today");
    expect(sinceText(t - DAY, t)).toBe("Yesterday");
    expect(sinceText(t - 6 * DAY, t)).toBe("6 days ago");
  });

  it("tops the chart's axis at a round even number at or above the busiest day", () => {
    expect([0, 1, 2, 3, 7, 10, 13, 48].map(axisTop)).toEqual([2, 2, 2, 4, 10, 10, 20, 100]);
  });

  it("leads the page with what waits today, and only with what is there", () => {
    const none = { toReview: 0, oldestWaitingAt: null, secondRatings: 0, toImport: 0, scheduledToday: 0, expiring: 0, expiringDays: 3 };
    expect(todayText(none, t)).toBe("Nothing is waiting for your review.");
    expect(todayText({ ...none, toReview: 7, oldestWaitingAt: t - 7 * DAY, secondRatings: 1, scheduledToday: 2, expiring: 8 }, t)).toBe(
      "7 interviews are waiting for your review, the oldest for 7 days. 1 interview needs your second rating. 2 interviews are scheduled today. 8 unused links run out in the next 3 days.",
    );
    expect(todayText({ ...none, toReview: 1, oldestWaitingAt: t - HOUR }, t)).toBe("1 interview is waiting for your review.");
  });
});

const through = (over: Partial<Throughput> = {}): Throughput => ({ invited: 0, finished: 0, lapsed: 0, decisions: 0, timeToFinish: null, timeToDecision: null, ...over });
function pipeline(over: Partial<Pipeline> = {}): Pipeline {
  const window = periodWindow(now, 7);
  return {
    window,
    current: through(),
    previous: through(),
    decisionsBy: { shortlist: 0, proceed: 0, hold: 0, reject: 0 },
    cohort: { invited: 0, started: 0, finished: 0, unfinished: 0, open: 0, decided: 0, movedForward: 0 },
    daily: Array.from({ length: 7 }, (_, i) => ({ day: new Date(2026, 11, 11 + i).getTime(), count: 0 })),
    ...over,
  };
}

describe("the pipeline block", () => {
  it("rates completion over the interviews that settled in the period, not over the links still open", () => {
    const p = pipeline({ current: through({ invited: 21, finished: 11, lapsed: 1 }), previous: through({ invited: 23, finished: 20, lapsed: 4 }) });
    const out = text(h(Figures, { p }));
    expect(out).toContain("Completion rate 92% 9 points higher than the 7 days before");
    expect(out).toContain("Invited 21 2 fewer than the 7 days before");
  });

  it("has no completion rate or times before anything settles, and splits decisions by kind", () => {
    const p = pipeline({ current: through({ invited: 3, decisions: 3 }), decisionsBy: { shortlist: 1, proceed: 0, hold: 0, reject: 2 } });
    const out = text(h(Figures, { p }));
    expect(out).toContain("Completion rate No figure yet");
    expect(out).toContain("Time to finish, median No figure yet");
    expect(out).toContain("Decisions 3 1 shortlisted, 2 rejected");
  });

  it("charts one column per day with a table twin, and says plainly when nothing was finished", () => {
    const daily = pipeline().daily.map((d, i) => ({ ...d, count: i === 6 ? 3 : i === 0 ? 1 : 0 }));
    const out = text(h(DailyChart, { p: pipeline({ daily }) }));
    expect(out).toContain("4 interviews finished in the last 7 days, the most on Thu 17 Dec (3).");
    expect(out).toContain("Show as a table");
    expect(out).toContain("Fri 11 Dec 1");
    expect(text(h(DailyChart, { p: pipeline() }))).toContain("No interview was finished in the last 7 days.");
  });

  it("shows each funnel step as a share of those invited, and the links still open", () => {
    const p = pipeline({ cohort: { invited: 20, started: 10, finished: 8, unfinished: 2, open: 10, decided: 4, movedForward: 1 } });
    const out = text(h(Funnel, { p }));
    expect(out).toContain("Started 10 50% of those invited");
    expect(out).toContain("Shortlisted or advanced 1 5% of those invited");
    expect(out).toContain("10 links are still open.");
    expect(text(h(Funnel, { p: pipeline() }))).toContain("Nobody was invited in the last 7 days.");
  });
});

const jobRow = (over: Partial<JobHealth>): JobHealth => ({
  id: "j",
  title: "Analyst",
  seniority: "Senior",
  lengthMinutes: 30,
  published: true,
  archived: false,
  invited: 0,
  started: 0,
  finished: 0,
  unfinished: 0,
  toReview: 0,
  oldestWaitingAt: null,
  lastActivityAt: null,
  ...over,
});

describe("the jobs table", () => {
  it("marks review that has waited 3 days or more, and leaves a shorter wait plain", () => {
    const html = renderToStaticMarkup(
      h(JobsTable, {
        now: t,
        jobs: [
          jobRow({ id: "stuck", title: "Stuck role", invited: 5, finished: 4, unfinished: 1, toReview: 2, oldestWaitingAt: t - 6 * DAY, lastActivityAt: t - 6 * DAY }),
          jobRow({ id: "fresh", title: "Fresh role", invited: 3, finished: 1, toReview: 1, oldestWaitingAt: t - DAY, lastActivityAt: t - HOUR }),
        ],
      }),
    );
    const rows = html.split("<tr").slice(2);
    expect(rows[0]).toContain("ui-tone-attention");
    expect(text(rows[0]!)).toContain("80%");
    expect(text(rows[0]!)).toContain("6 days");
    expect(rows[1]).not.toContain("ui-tone-attention");
    expect(text(rows[1]!)).toContain("1 day");
    expect(text(rows[1]!)).toContain("Today");
  });

  it("shows a draft job nobody was invited to without a rate", () => {
    const out = text(h(JobsTable, { now: t, jobs: [jobRow({ published: false, title: "Intern" })] }));
    expect(out).toContain("Draft");
    expect(out).toContain("Not yet");
    expect(out).toContain("Nobody invited");
  });
});

describe("coming up", () => {
  const item = (i: number) => ({ candidateId: `c${i}`, name: `Person ${i}`, jobId: "j", jobTitle: "Analyst" });

  it("counts what the short lists leave out", () => {
    const data = {
      scheduled: [1, 2, 3].map((i) => ({ ...item(i), startsAt: t + i * HOUR })),
      scheduledTotal: 5,
      today: 3,
      expiring: [4, 5, 6].map((i) => ({ ...item(i), expiresAt: t + i * HOUR })),
      expiringTotal: 4,
    };
    const out = text(h(ComingUpList, { data, allScheduled: 3, now: t }));
    expect(out).toContain("2 more interviews are scheduled in the next 7 days.");
    expect(out).toContain("1 more link runs out in the next 3 days.");
    expect(out).toContain("Person 1 Analyst Today, 11:00");
  });

  it("says when nothing is scheduled", () => {
    const out = text(h(ComingUpList, { data: { scheduled: [], scheduledTotal: 0, today: 0, expiring: [], expiringTotal: 0 }, allScheduled: 0, now: t }));
    expect(out).toContain("Nothing is scheduled in the next 7 days.");
    expect(out).not.toContain("more");
  });
});
