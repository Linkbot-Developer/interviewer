import { createElement as h } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ComingUpList } from "@/components/dashboard/coming-up";
import { AvailabilityNote } from "@/components/jobs/availability-note";
import { CalendarPersonLine } from "@/components/jobs/calendar-person-line";
import { localValue } from "@/components/jobs/timing-draft";
import { readSource } from "./read-source";

vi.mock("@/app/dashboard/calendar-actions", () => ({ checkAvailabilityAction: vi.fn(), disconnectCalendarAccountAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe("who the invitation goes on", () => {
  it("names the connected person and offers Not you?", () => {
    const out = html(h(CalendarPersonLine, { person: { name: "Alice Tan", connectHref: "/api/lark/connect?next=/x" }, calendarLabel: "Lark Calendar" }));
    expect(out).toContain("Invitations go on Alice Tan");
    expect(out).toContain("Not you?");
    expect(out).not.toContain("/api/lark/connect");
  });

  it("tells an unconnected person the invitation goes on the shared calendar, with a plain link to connect", () => {
    const out = html(h(CalendarPersonLine, { person: { name: null, connectHref: "/api/lark/connect?next=%2Fdashboard%2Fjobs%2Fj1" }, calendarLabel: "Lark Calendar" }));
    expect(out).toContain("the shared calendar, not yours");
    expect(out).toMatch(/<a href="\/api\/lark\/connect\?next=%2Fdashboard%2Fjobs%2Fj1"[^>]*>Connect your Lark Calendar account<\/a>/);
  });
});

describe("the availability note", () => {
  it("is an empty polite status region until there is a time to check", () => {
    const out = html(h(AvailabilityNote, { id: "inv-free-p1", jobId: "j1", startsAt: "", timeFactor: 100, calendarLabel: "Lark Calendar", onPick: () => undefined }));
    expect(out).toContain('id="inv-free-p1"');
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-live="polite"');
    expect(out).not.toMatch(/Busy|Free in|Checking/);
  });

  it("converts a suggestion back to the value a datetime-local field holds, in local time", () => {
    const d = new Date(2027, 0, 12, 9, 5);
    expect(localValue(d)).toBe("2027-01-12T09:05");
    expect(new Date(localValue(d)).getTime()).toBe(d.getTime());
  });

  it("is advice only, on the meeting form where the interviewer attends: it never disables sending", () => {
    const src = readSource("src/components/jobs/human-invite-form.tsx");
    expect(src).toMatch(/calendarPerson && calendarLabel && <AvailabilityNote/);
    expect(src).toMatch(/<Button variant="primary" loading=\{pending\} className/);
    expect(readSource("src/components/jobs/ai-invite-rows.tsx")).not.toContain("AvailabilityNote");
  });
});

describe("where it is wired", () => {
  it("keeps the three plain navigation words and adds no new item", () => {
    expect(readSource("src/components/shell/main-nav.tsx")).not.toMatch(/interviews/i);
  });

  it("links to the list from the dashboard home, only when something is scheduled", () => {
    const empty = { scheduled: [], scheduledTotal: 0, today: 0, expiring: [], expiringTotal: 0 };
    const now = Date.now();
    expect(html(h(ComingUpList, { data: empty, allScheduled: 0, now }))).not.toContain('href="/dashboard/interviews"');
    expect(html(h(ComingUpList, { data: empty, allScheduled: 2, now }))).toContain('href="/dashboard/interviews"');
    expect(readSource("src/app/dashboard/page.tsx")).toMatch(/allScheduled=\{/);
  });

  it("guards the Lark routes with the recruiter session in the proxy and in the handlers", () => {
    expect(readSource("src/proxy.ts")).toMatch(/PROTECTED = [^\n]*api\\\/lark/);
    expect(readSource("src/app/api/lark/connect/route.ts")).toContain("getRecruiter()");
    expect(readSource("src/app/api/lark/callback/route.ts")).toContain("getRecruiter()");
  });

  it("checks the state before it uses the code, and never logs the code or the user's token", () => {
    const cb = readSource("src/app/api/lark/callback/route.ts");
    expect(cb.indexOf("await finishConnect")).toBeGreaterThan(-1);
    expect(cb.indexOf("await finishConnect")).toBeLessThan(cb.indexOf("await larkPersonFromCode"));
    expect(cb).not.toMatch(/console\./);
    expect(cb).not.toMatch(/logError\([^)]*code/);
  });

  it("sends the Connect link by a real navigation, so the browser never prefetches or fetches the redirect to Lark", () => {
    expect(readSource("src/app/dashboard/interviews/page.tsx")).toMatch(/<LinkButton plain href="\/api\/lark\/connect/);
    expect(readSource("src/components/jobs/calendar-person-line.tsx")).toMatch(/<a href=\{person\.connectHref\}/);
  });

  it("makes the interviews page a server-rendered, uncached, recruiter-only page", () => {
    const src = readSource("src/app/dashboard/interviews/page.tsx");
    expect(src).toContain("requireRecruiter()");
    expect(src).toContain('export const dynamic = "force-dynamic"');
  });

  it("passes the signed-in person to every invitation the three call sites make", () => {
    expect(readSource("src/app/dashboard/actions.ts")).toMatch(/sendInvitation\(db, \{[^\n]*organizer: await currentOrganizer\(provider\)/);
    expect(readSource("src/app/dashboard/stages/actions.ts")).toMatch(/organizer: await currentOrganizer\(provider\)/);
    expect(readSource("src/app/dashboard/stages/actions.ts")).toMatch(/inviteApplicantCore\([^\n]*organizer: await currentOrganizer/);
    expect(readSource("src/lib/stages/invite-applicant.ts")).toContain("organizer: ctx.organizer");
  });
});
