import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { GET as candidateExport } from "@/app/api/candidates/[id]/export/route";
import { GET as jobExport } from "@/app/api/jobs/[id]/export/route";
import * as tables from "@/lib/db/schema";
import { agreementSnapshots, auditLog } from "@/lib/db/schema";
import { BAND_LABELS } from "@/lib/report/schema";
import { deleteCandidateData } from "@/lib/retention";
import { RELATED_TABLES } from "@/lib/retention-columns";
import { getReviewView } from "@/lib/review/view";
import { candidateRow } from "../helpers/app-db";
import { aiViewsOf, compIds, completedCandidate, db, rateAll, ratingsOf, signInAs, t0, undrawnCandidate, useReviewDb, userA, userB, viewerA } from "./p2-review-fixture";

useReviewDb("p2-review-exports");

describe("erasure of review data", () => {
  it("leaves zero rows in the ledger, view and AI tables, clears the second-rating fields, and keeps snapshot rows", async () => {
    const c = await completedCandidate("jobA");
    const other = await completedCandidate("jobA");
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await rateAll(other.id);
    await getReviewView(db, c.id, viewerA());
    expect(await aiViewsOf(c.id)).toHaveLength(1);
    await db.insert(agreementSnapshots).values({ id: "snap1", periodStart: "2026-11-14", periodEnd: "2026-12-14", competencyId: "*", statistic: "icc_2_1", nPairs: 40, raters: 2, estimate: 0.5, ciLow: 0.3, ciHigh: 0.7, retentionDays: 30, createdAt: t0 });
    const snapsBefore = await db.select().from(agreementSnapshots);

    expect(await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false)).toBe(true);

    for (const [name, treatment] of Object.entries(RELATED_TABLES)) {
      if (treatment.treatment !== "deleted") continue;
      const table = (tables as unknown as Record<string, { candidateId: Parameters<typeof eq>[0] }>)[name]!;
      const left = await db.select().from(table as never).where(eq(table.candidateId, c.id));
      expect(left, name).toHaveLength(0);
    }
    expect(await ratingsOf(c.id)).toHaveLength(0);
    expect(await aiViewsOf(c.id)).toHaveLength(0);
    const after = await candidateRow(db, c.id);
    expect([after.secondRating, after.secondRatingDraw]).toEqual([null, null]);
    expect(await db.select().from(agreementSnapshots)).toEqual(snapsBefore);
    expect((await ratingsOf(other.id)).length).toBe(compIds.length);
  });

  it("writes one restore-log line with the pseudonym and the time, never the id or the name", async () => {
    const c = await completedCandidate();
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false);
    spy.mockRestore();
    const erased = lines.filter((l) => l.includes("retention.erased"));
    expect(erased).toHaveLength(1);
    const parsed = JSON.parse(erased[0]!);
    expect(parsed.pseudonym).toMatch(/^erased_/);
    expect(typeof parsed.at).toBe("string");
    expect(erased[0]).not.toContain(c.id);
    expect(erased[0]).not.toContain(c.name);
  });
});

describe("exports respect the rule", () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const csv = async (jobId: string) => (await jobExport(new Request("http://x"), params(jobId))).text();
  const rowFor = (text: string, name: string) => text.split("\n").find((l) => l.startsWith(name)) ?? "";
  const exportPacket = async (candidateId: string) => JSON.parse(await (await candidateExport(new Request("http://x"), params(candidateId))).text());

  it("job export in Rate first: fit, weighted score and AI scores are blank until the exporting person has scored that candidate in full", async () => {
    const c = await completedCandidate();
    await signInAs(userA.email, userA.id);
    let line = rowFor(await csv("job1"), c.name);
    expect(line).toBeTruthy();
    expect(line).not.toContain("3.62");
    expect(line).not.toContain(BAND_LABELS.solid.label);
    await rateAll(c.id, "2");
    line = rowFor(await csv("job1"), c.name);
    expect(line).toContain("3.62");
    expect(line).toContain(BAND_LABELS.solid.label);
    expect(line.split(",").filter((x) => x === "2").length).toBe(compIds.length);
    await signInAs(userB.email, userB.id);
    const other = rowFor(await csv("job1"), c.name);
    expect(other.split(",").filter((x) => x === "2")).toHaveLength(0);
    expect(other).not.toContain("3.62");
  });

  it("job export keeps a scorecard-source column that does not depend on visibility", async () => {
    const c = await completedCandidate();
    await signInAs(userB.email, userB.id);
    expect(rowFor(await csv("job1"), c.name)).toContain("test-model");
  });

  it("an Assisted job exports the numbers", async () => {
    const c = await completedCandidate("jobA");
    await signInAs(userB.email, userB.id);
    const line = rowFor(await csv("jobA"), c.name);
    expect(line).toContain("3.62");
    expect(line).toContain(BAND_LABELS.solid.label);
  });

  it("candidate export in Rate first: AI numbers and rationale only once the exporting person has scored every competency, quotes always; own ratings only", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    const withheld = (packet: { aiAssessment: unknown }) => {
      const text = JSON.stringify(packet.aiAssessment);
      expect(text).not.toContain("3.62");
      expect(text).not.toContain("solid");
      expect(text).not.toContain("Gave a concrete example.");
      expect(text).toContain("I led the migration");
    };
    let packet = await exportPacket(c.id);
    withheld(packet);
    expect(packet.aiAssessment.producedBy).toBe("test-model");
    await rateAll(c.id, "5");
    packet = await exportPacket(c.id);
    expect(packet.aiAssessment.band).toBe("solid");
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.withheld).toBeUndefined();
    expect(Object.values(packet.humanReview.reviewerScores as Record<string, number>)).toEqual(compIds.map(() => 5));
    await signInAs(userB.email, userB.id);
    packet = await exportPacket(c.id);
    withheld(packet);
    expect(packet.humanReview.reviewerScores ?? {}).toEqual({});
  });

  it("candidate export in Assisted returns the full report", async () => {
    const c = await completedCandidate("jobA");
    await signInAs(userB.email, userB.id);
    const packet = await exportPacket(c.id);
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.band).toBe("solid");
  });

  it("candidate export hides scores that older audit rows carried in their detail", async () => {
    const c = await completedCandidate();
    await db.insert(auditLog).values({ actor: "old@example.com", action: "reviewer_score_set", candidateId: c.id, jobId: "job1", detail: "someone: 4", createdAt: t0 });
    await signInAs(userB.email, userB.id);
    const packet = await exportPacket(c.id);
    const old = packet.activity.find((a: { action: string }) => a.action === "reviewer_score_set");
    expect(old.detail).toBeNull();
  });
});
