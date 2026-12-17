import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => (await import("../helpers/next-request")).nextServer(await importOriginal<typeof import("next/server")>()));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { candidatePseudonym } from "@/lib/audit";
import { auditLog, calendarEvents, candidates } from "@/lib/db/schema";
import { CALENDARS, cancelInvitations, invitationText, retryCancellations } from "@/lib/meetings/calendar";
import { HOUR, db, invite, useOpsDb } from "./p2-ops-fixture";

useOpsDb();

describe("calendar cancellation after erasure", () => {
  async function candidateWithEvent(provider: "lark" | "google" | "microsoft" = "lark") {
    const { candidate } = await invite();
    await db.insert(calendarEvents).values({ id: `ev_${candidate.id}`, candidateId: candidate.id, provider, eventId: "e1", calendarId: "c1", startsAt: new Date(), endsAt: new Date(Date.now() + HOUR), timeZone: "UTC", createdAt: new Date() });
    return candidate;
  }
  const auditFor = (id: string) => db.select().from(auditLog).where(eq(auditLog.candidateId, id));

  it("writes the cancellation under the candidate's pseudonym, never the plain id", async () => {
    const c = await candidateWithEvent();
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    expect(await cancelInvitations(db, c.id, "recruiter@example.com")).toBe(0);
    expect(await auditFor(c.id)).toHaveLength(0);
    const rows = await auditFor(candidatePseudonym(c.id));
    expect(rows.map((r) => [r.action, r.detail, r.actor])).toEqual([["calendar_invite_cancelled", null, "recruiter@example.com"]]);
  });

  it("does the same for the first failure and for the retry that follows an erasure", async () => {
    const c = await candidateWithEvent();
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockRejectedValue(new Error("provider is down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await cancelInvitations(db, c.id, "recruiter@example.com")).toBe(1);
    expect((await auditFor(candidatePseudonym(c.id))).map((r) => r.action)).toEqual(["calendar_invite_failed"]);
    cancel.mockResolvedValue(undefined);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, c.id));
    expect(await retryCancellations(db)).toBeGreaterThanOrEqual(1);
    expect((await auditFor(candidatePseudonym(c.id))).map((r) => r.action)).toEqual(["calendar_invite_failed", "calendar_invite_cancelled"]);
    expect(await auditFor(c.id)).toHaveLength(0);
  });
});

describe("invitation wording", () => {
  const base = { agencyName: "Acme Staffing", jobTitle: "Finance Lead", link: "https://example.com/i/TOKEN", minutes: 45 };

  const AI_TITLE = "AI interview: Finance Lead (Acme Staffing)";
  const HUMAN_TITLE = "Interview with Acme Staffing: Finance Lead";
  const AI_BODY = [
    "Your interview for Finance Lead with Acme Staffing.",
    "At the time below, open your private link on the device you will use. You need a microphone. The interview takes about 45 minutes:",
    "https://example.com/i/TOKEN",
    "",
    "The interview is led by an AI interviewer. Before it starts, you will see how it works and what happens to your answers, and you decide whether to go ahead. A person at the agency makes every decision. The link is personal and starts one interview. Please do not share it.",
  ].join("\n");

  it("AI interview: title and body equal the approved text", () => {
    const t = invitationText({ ...base, invite: { kind: "ai" } });
    expect(t.title).toBe(AI_TITLE);
    expect(t.description).toBe(AI_BODY);
    expect(t.description).not.toContain("works once");
    expect(t.joinUrl).toBe(base.link);
  });

  it("human-led: new title, body unchanged", () => {
    const t = invitationText({ ...base, invite: { kind: "meeting", providerLabel: "Google Meet", meetingUrl: "https://meet.example.com/abc" } });
    expect(t.title).toBe(HUMAN_TITLE);
    expect(t.description).toBe(
      [
        "Your interview for Finance Lead with Acme Staffing, held on Google Meet with a member of our team.",
        "",
        "Before the meeting, please open this private link. It explains how the meeting transcript would be used and lets you agree or decline:",
        "https://example.com/i/TOKEN",
        "",
        "Join the meeting:",
        "https://meet.example.com/abc",
        "",
        "A person makes every decision. Declining does not cancel your interview.",
      ].join("\n"),
    );
  });

  it("matches section I of the approved-wording file while that file is present", () => {
    const file = path.resolve(import.meta.dirname, "../../.mission/uiux/artifacts/legal/approved-wording.md");
    if (!existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    const section = text.slice(text.indexOf("## I. Calendar invitation"), text.indexOf("## J."));
    expect(section).toContain("`AI interview: {jobTitle} ({agency})`");
    expect(section).toContain("`Interview with {agency}: {jobTitle}`");
    for (const line of AI_BODY.split("\n").filter(Boolean)) {
      const wanted = line.replace("Finance Lead", "{jobTitle}").replace("Acme Staffing", "{agency}").replace("about 45", "about {N}").replace("https://example.com/i/TOKEN", "{link}");
      expect(section, wanted).toContain(wanted);
    }
  });
});
