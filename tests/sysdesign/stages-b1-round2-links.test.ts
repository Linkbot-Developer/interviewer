import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { rescheduleStage, sendNextLink } from "@/app/dashboard/stages/actions";
import { calendarEvents, candidates } from "@/lib/db/schema";
import { generateToken, hashToken } from "@/lib/invite";
import { CALENDARS } from "@/lib/meetings/calendar";
import { getApplicationView } from "@/lib/stages/api";
import { rescheduleStageRow } from "@/lib/stages/schedule";
import { candidateRow } from "../helpers/app-db";
import { ENV_EMAIL, H, completedStage, consumeLink, db, insertLarkEvent, proceededStage, signIn, stageSeeder, useStagesDb, type StageRow } from "./stages-b1-fixture";

const seed = stageSeeder("r2", { note: "private note" });
const liveEvents = (id: string) => db.select().from(calendarEvents).where(and(eq(calendarEvents.candidateId, id), isNull(calendarEvents.cancelledAt)));
const tokenOf = (link: string) => link.split("/i/")[1]!;
const viewer = { email: ENV_EMAIL, userId: null };

async function scheduled(extra: Partial<StageRow> = {}, mode?: "scheduled") {
  const now = Date.now();
  const token = generateToken();
  const s = await seed([proceededStage(0), { stageIndex: 1, tokenHash: hashToken(token), linkIssuedAt: new Date(now - H), openAt: new Date(now - H), closeAt: new Date(now + 4 * H), ...extra }], { mode });
  return { ...s, token, id: s.ids[1]! };
}

function stubLarkCalendar() {
  const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
  vi.spyOn(CALENDARS.lark, "missing").mockReturnValue([]);
  const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId: "e-new", calendarId: "c1" } as never);
  return { cancel, schedule };
}

useStagesDb("stages-b1r2-links", { larkCalendar: true });

describe("reschedule: old link dead, stage 'unsent', one new calendar event on re-send", () => {
  it("cancels the old event, leaves no live event, kills the old link, shows 'unsent' and next action send_link", async () => {
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await scheduled();
    await insertLarkEvent(s.id, "e-old");
    const now = Date.now();
    expect(await rescheduleStageRow(db, s.id, now - 60_000, now + 6 * H, "r@example.com")).toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await liveEvents(s.id)).toHaveLength(0);
    expect(await db.select().from(calendarEvents).where(eq(calendarEvents.candidateId, s.id))).toHaveLength(1);
    expect(await consumeLink(s.token)).toMatchObject({ ok: false });
    const row = await candidateRow(db, s.id);
    expect(row.linkIssuedAt).toBeNull();
    expect(row.tokenHash).not.toBe(hashToken(s.token));
    expect(row.closeAt!.getTime()).toBe(now + 6 * H);
    const view = await getApplicationView(db, s.appId, viewer);
    expect(view!.stages[1]!.linkState).toBe("unsent");
    expect(view!.nextAction).toBe("send_link");
  });

  it("sendNextLink({ via: 'calendar' }) then creates exactly one new event and a link that works; a second send creates none", async () => {
    await signIn();
    const { schedule } = stubLarkCalendar();
    const s = await scheduled();
    await insertLarkEvent(s.id, "e-old");
    const now = Date.now();
    expect((await rescheduleStage(s.id, now - 60_000, now + 6 * H)).ok).toBe(true);
    const sent = await sendNextLink(s.id, { via: "calendar" });
    expect(sent.ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
    const events = await liveEvents(s.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.eventId).toBe("e-new");
    const token = sent.ok && sent.link ? tokenOf(sent.link) : "";
    expect(token).not.toBe(s.token);
    expect((await consumeLink(token)).ok).toBe(true);
    expect((await sendNextLink(s.id, { via: "calendar" })).ok).toBe(false);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(await liveEvents(s.id)).toHaveLength(1);
  });

  it("a missed stage rescheduled into an open window is 'unsent' too", async () => {
    const now = Date.now();
    const s = await scheduled({ openAt: new Date(now - 3 * H), closeAt: new Date(now - H), missedAt: new Date(now - H) });
    expect((await rescheduleStageRow(db, s.id, now - 1000, now + 3 * H, "r@example.com")).ok).toBe(true);
    const view = await getApplicationView(db, s.appId, viewer);
    expect(view!.stages[1]!.linkState).toBe("unsent");
    expect(view!.nextAction).toBe("send_link");
  });
});

describe("round 3: sendNextLink does not need the window to be open now", () => {
  const FUTURE = () => ({ openAt: new Date(Date.now() + 2 * 24 * H), closeAt: new Date(Date.now() + 2 * 24 * H + 4 * H) });

  it("before the window, in gated and in scheduled mode: the link is issued ('waiting_window'), the candidate gets not_open_yet with openAt until then, then it opens", async () => {
    await signIn();
    for (const mode of ["gated", "scheduled"] as const) {
      const w = FUTURE();
      const s = await seed([proceededStage(0), { stageIndex: 1, ...w }], { mode });
      const sent = await sendNextLink(s.ids[1]!);
      expect(sent.ok, mode).toBe(true);
      const token = tokenOf(sent.link!);
      const view = await getApplicationView(db, s.appId, viewer);
      expect(view!.stages[1]!.linkState, mode).toBe("waiting_window");
      expect(await consumeLink(token), mode).toMatchObject({ ok: false, reason: "not_open_yet", openAt: w.openAt.getTime() });
      await db.update(candidates).set({ openAt: new Date(Date.now() - 1000) }).where(eq(candidates.id, s.ids[1]!));
      expect((await consumeLink(token)).ok, mode).toBe(true);
    }
  });

  it("is refused for a stage whose predecessor has not been proceeded ('not approved'), and nothing is issued", async () => {
    await signIn();
    for (const pred of [completedStage(0), completedStage(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r" })]) {
      const s = await seed([pred, { stageIndex: 1, ...FUTURE() }], { mode: "scheduled" });
      const r = await sendNextLink(s.ids[1]!);
      expect(r.ok).toBe(false);
      expect(r.link).toBeUndefined();
      expect(r.error).toMatch(/not approved|not been advanced/i);
      expect((await candidateRow(db, s.ids[1]!)).linkIssuedAt).toBeNull();
    }
  });

  it("is refused for a cancelled stage, a closed window and an ended application", async () => {
    await signIn();
    const cancelled = await seed([proceededStage(0), { stageIndex: 1, ...FUTURE(), cancelledAt: new Date() }]);
    expect((await sendNextLink(cancelled.ids[1]!)).ok).toBe(false);
    const closed = await seed([proceededStage(0), { stageIndex: 1, openAt: new Date(Date.now() - 3 * H), closeAt: new Date(Date.now() - H) }]);
    expect((await sendNextLink(closed.ids[1]!)).ok).toBe(false);
    const rejected = await seed([proceededStage(0), { stageIndex: 1, ...FUTURE() }], { app: { status: "rejected" } });
    expect((await sendNextLink(rejected.ids[1]!)).ok).toBe(false);
  });

  it("reschedule into the FUTURE, then re-send by calendar: exactly one new event for the new window, old link dead, candidate gets 425 until openAt", async () => {
    await signIn();
    const { cancel, schedule } = stubLarkCalendar();
    const now = Date.now();
    const s = await scheduled({}, "scheduled");
    await insertLarkEvent(s.id, "e-old");
    const openAt = now + 3 * 24 * H;
    expect((await rescheduleStage(s.id, openAt, openAt + 5 * H)).ok).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await liveEvents(s.id)).toHaveLength(0);
    expect(await consumeLink(s.token)).toMatchObject({ ok: false });

    const sent = await sendNextLink(s.id, { via: "calendar" });
    expect(sent.ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect((schedule.mock.calls[0]![0] as { start: Date }).start.getTime()).toBe(openAt);
    expect(await liveEvents(s.id)).toHaveLength(1);
    expect(await consumeLink(tokenOf(sent.link!))).toMatchObject({ ok: false, reason: "not_open_yet", openAt });
    expect((await sendNextLink(s.id, { via: "calendar" })).ok).toBe(false);
    expect(schedule).toHaveBeenCalledTimes(1);
  });
});
