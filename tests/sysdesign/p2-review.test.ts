import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { setReviewerScore } from "@/app/dashboard/actions";
import { setReviewMode } from "@/app/dashboard/review/actions";
import { comparison } from "@/lib/comparison";
import { auditLog } from "@/lib/db/schema";
import { assessmentView } from "@/lib/review/visibility";
import { getReviewView } from "@/lib/review/view";
import { fd } from "../helpers/form";
import { ENV_EMAIL, aiViewsOf, compIds, completedCandidate, db, jobRow, rateAll, ratingsOf, report, signInAs, t0, undrawnCandidate, useReviewDb, userA, viewerA, viewerB } from "./p2-review-fixture";

useReviewDb("p2-review");

describe("assessmentView: Rate first opens the AI's assessment once the viewer has scored every competency", () => {
  const hidden = (v: NonNullable<Awaited<ReturnType<typeof getReviewView>>>) => {
    expect(v.aiVisible).toBe(false);
    expect(v).not.toHaveProperty("overall");
    expect(v.competencies).toHaveLength(compIds.length);
    for (const comp of v.competencies) {
      expect(comp).not.toHaveProperty("ai");
      expect(comp.quotes[0]?.quote).toBe("I led the migration");
    }
    expect(JSON.stringify(v)).not.toContain("3.62");
    expect(JSON.stringify(v)).not.toContain("Gave a concrete example");
  };

  it("returns quotes only until the last competency is scored, then the fit, narrative, scores and rationales", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    let v = (await getReviewView(db, c.id, viewerA()))!;
    hidden(v);
    expect(v.unrated).toEqual(compIds);
    for (const id of compIds.slice(0, -1)) await setReviewerScore(c.id, id, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerA()))!;
    hidden(v);
    expect(v.unrated).toEqual([compIds.at(-1)]);
    expect(await aiViewsOf(c.id)).toHaveLength(0);
    await setReviewerScore(c.id, compIds.at(-1)!, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.unrated).toEqual([]);
    expect(v.aiVisible).toBe(true);
    expect(v.overall).toMatchObject({ band: "solid", weightedScore: 3.62, coverage: 1, strengths: ["Clear examples"], gaps: ["Little on stakeholders"] });
    expect(v.overall?.summary).toMatch(/summary/);
    expect(v.competencies.map((x) => x.ai?.score)).toEqual(report().competencies.map((x) => x.score));
    expect(v.competencies.every((x) => x.ai?.rationale === "Gave a concrete example.")).toBe(true);
    expect(await aiViewsOf(c.id)).toHaveLength(1);
    hidden((await getReviewView(db, c.id, viewerB()))!);
  });

  it("a cleared score counts as not scored, so the assessment closes again until it is scored", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "3");
    expect((await getReviewView(db, c.id, viewerA()))!.aiVisible).toBe(true);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "" }));
    const v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.unrated).toEqual([compIds[0]]);
    hidden(v);
  });

  it("Assisted shows the AI's assessment at once, to anyone", async () => {
    const c = await completedCandidate("jobA");
    const v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.aiVisible).toBe(true);
    expect(v.overall?.band).toBe("solid");
    expect(v.overall?.weightedScore).toBe(3.62);
    expect(v.competencies.map((x) => x.ai?.score)).toEqual(report().competencies.map((x) => x.score));
    expect(v.overall?.summary).toMatch(/summary/);
  });

  it("every existing and new job defaults to rate_first", async () => {
    expect((await jobRow("job1")).reviewMode).toBe("rate_first");
  });

  it("assessmentView is a pure function of its inputs", async () => {
    const c = await completedCandidate();
    const job = await jobRow("job1");
    const assisted = { ...job, reviewMode: "assisted" as const };
    const view = assessmentView(job, c, report(), [], viewerA());
    expect(view.aiVisible).toBe(false);
    expect(JSON.stringify(view)).not.toContain("3.62");
    expect(JSON.stringify(view)).not.toContain("solid");
    expect(assessmentView(assisted, c, report(), [], viewerA()).overall?.band).toBe("solid");
    const rows = (who: { email: string; userId: string | null }, role: "first" | "second" = "first") =>
      compIds.map((competencyId, i) => ({ id: `r${i}${role}`, competencyId, score: 3, raterEmail: who.email, raterUserId: who.userId, role, createdAt: t0 }));
    expect(assessmentView(job, c, report(), rows(viewerA()), viewerA()).overall?.band).toBe("solid");
    expect(assessmentView(job, c, report(), rows(viewerB()), viewerA()).aiVisible).toBe(false);
    const drawn = { ...c, secondRating: "requested" as const };
    expect(assessmentView(assisted, drawn, report(), rows(viewerA()), viewerB()).aiVisible).toBe(false);
    expect(assessmentView(assisted, drawn, report(), [...rows(viewerA()), ...rows(viewerB(), "second")], viewerB()).aiVisible).toBe(false);
    expect(assessmentView(assisted, drawn, report(), rows(viewerA()), viewerA()).aiVisible).toBe(true);
  });

  it("records sawAiAt once, the first time numbers are returned; later ratings carry it, earlier ones do not", async () => {
    const c = await completedCandidate("jobA");
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" }));
    const t1 = new Date("2026-12-14T10:00:00Z");
    const t2 = new Date("2026-12-14T11:00:00Z");
    await getReviewView(db, c.id, viewerA(), { now: t1 });
    await getReviewView(db, c.id, viewerA(), { now: t2 });
    const views = await aiViewsOf(c.id);
    expect(views).toHaveLength(1);
    expect(views[0]!.firstAt.getTime()).toBe(t1.getTime());
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "5" }));
    const all = await ratingsOf(c.id);
    expect(all.find((r) => r.competencyId === compIds[0])!.sawAiAt).toBeNull();
    expect(all.find((r) => r.competencyId === compIds[1])!.sawAiAt!.getTime()).toBe(t1.getTime());
  });

  it("another viewer's first view is recorded separately", async () => {
    const c = await completedCandidate("jobA");
    await getReviewView(db, c.id, viewerA(), { now: t0 });
    await getReviewView(db, c.id, viewerB(), { now: t0 });
    expect(await aiViewsOf(c.id)).toHaveLength(2);
  });
});

describe("review mode", () => {
  it("only an administrator can change it, and it is audited", async () => {
    const before = await jobRow("job1");
    await signInAs(userA.email, userA.id);
    const refused = await setReviewMode("job1", "assisted");
    expect(refused.ok).toBe(false);
    expect((await jobRow("job1")).reviewMode).toBe(before.reviewMode);

    await signInAs(ENV_EMAIL, null);
    const done = await setReviewMode("job1", "assisted");
    expect(done.ok).toBe(true);
    expect((await jobRow("job1")).reviewMode).toBe("assisted");
    const trail = (await db.select().from(auditLog).where(eq(auditLog.jobId, "job1"))).filter((a) => a.action === "review_mode_changed");
    expect(trail.at(-1)).toMatchObject({ actor: ENV_EMAIL, detail: "assisted" });
    await setReviewMode("job1", "rate_first");
    expect((await jobRow("job1")).reviewMode).toBe("rate_first");
    expect((await setReviewMode("job1", "nonsense" as never)).ok).toBe(false);
    expect((await setReviewMode("missing", "assisted")).ok).toBe(false);
  });
});

describe("compare data respects the rule", () => {
  it("in Rate first returns AI numbers only for an interview this viewer has scored in full, and a viewer's own ratings only", async () => {
    const job = await jobRow("job1");
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    const rowOf = async (viewer: { email: string; userId: string }) => (await comparison(db, job, viewer)).rows.find((r) => r.candidate.id === c.id)!;
    let row = await rowOf(viewerA());
    expect(row.aiVisible).toBe(false);
    expect(row.report).toBeNull();
    expect(row.hasReport).toBe(true);
    expect(row.cells.every((x) => x.ai === null && x.reviewer === null)).toBe(true);
    await rateAll(c.id, "2");
    row = await rowOf(viewerA());
    expect(row.aiVisible).toBe(true);
    expect(row.report?.band).toBe("solid");
    expect(row.cells.map((x) => x.ai)).toEqual(report().competencies.map((x) => x.score));
    expect(row.cells.every((x) => x.reviewer === 2)).toBe(true);
    const other = await rowOf(viewerB());
    expect(other.aiVisible).toBe(false);
    expect(other.cells.every((x) => x.ai === null && x.reviewer === null)).toBe(true);
  });

  it("fails closed with no viewer", async () => {
    const { rows } = await comparison(db, await jobRow("job1"));
    for (const r of rows) {
      expect(r.aiVisible).toBe(false);
      expect(r.report).toBeNull();
    }
  });

  it("Assisted jobs show the numbers, and note that the viewer saw them", async () => {
    const job = await jobRow("jobA");
    const c = await completedCandidate("jobA");
    const { rows } = await comparison(db, job, viewerB());
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const blind = r.candidate.secondRating === "requested";
      expect(r.aiVisible, r.candidate.name).toBe(!blind);
      expect(r.report?.band).toBe(blind ? undefined : "solid");
    }
    expect(rows.find((r) => r.candidate.id === c.id)!.aiVisible).toBe(true);
    expect(await aiViewsOf(c.id)).toHaveLength(1);
  });
});
