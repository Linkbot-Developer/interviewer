import { describe, expect, it } from "vitest";
import { templateGuide } from "@/lib/guide/mock";
import { guideSchema } from "@/lib/guide/schema";
import { stagePresets, validateStagePlan } from "@/lib/stages/presets";
import type { StageDef } from "@/lib/stages/types";

const job = { title: "Finance Lead", description: "Billing and reconciliation across several entities.", seniority: "Senior", lengthMinutes: 45 };
const guide = templateGuide(job);
const allRoundIds = guide.rounds.map((r) => r.id);

describe("stagePresets", () => {
  it("offers three, two and later, and every preset is a valid plan covering every round once", () => {
    const presets = stagePresets(guide);
    expect(presets.map((p) => p.id)).toEqual(["three", "two", "later"]);
    for (const p of presets) {
      const v = validateStagePlan(guide, "gated", p.stages);
      expect(v.issues, p.id).toEqual([]);
      expect(p.stages.flatMap((s) => s.roundIds).sort(), p.id).toEqual([...allRoundIds].sort());
    }
  });

  it("three is Screen / Deep dive / Final, two is Screen + Deep dive, later is one session", () => {
    const by = Object.fromEntries(stagePresets(guide).map((p) => [p.id, p]));
    expect(by.three!.stages.map((s) => s.title)).toEqual(["Screen", "Deep dive", "Final"]);
    expect(by.two!.stages.map((s) => s.title)).toEqual(["Screen", "Deep dive"]);
    expect(by.later!.stages).toHaveLength(1);
    expect(by.later!.stages[0]!.roundIds).toEqual(allRoundIds);
  });

  it("stage length is the sum of its rounds' minutes and every stage is AI-led by default", () => {
    for (const s of stagePresets(guide).find((p) => p.id === "three")!.stages) {
      const minutes = s.roundIds.reduce((n, id) => n + guide.rounds.find((r) => r.id === id)!.minutes, 0);
      expect(s.lengthMin).toBe(Math.max(1, minutes));
      expect(s.kind).toBe("ai");
    }
  });

  it("falls back to one session when the guide lacks a round type", () => {
    const thin = guideSchema.parse({ rounds: guide.rounds.filter((r) => r.type !== "technical" && r.type !== "situational") });
    const thinPresets = stagePresets(thin);
    const three = thinPresets.find((x) => x.id === "three")!;
    expect(three.fallback).toBe(true);
    expect(three.stages).toHaveLength(1);
    expect(validateStagePlan(thin, "gated", three.stages).ok).toBe(true);
    // "two" still has rounds for both stages, so it is not a fallback.
    expect(thinPresets.find((x) => x.id === "two")!.fallback).toBeUndefined();
    expect(thinPresets.every((p) => validateStagePlan(thin, "gated", p.stages).ok)).toBe(true);
  });
});

describe("validateStagePlan", () => {
  const ok = (): StageDef[] => stagePresets(guide).find((p) => p.id === "two")!.stages;

  it("accepts a good plan", () => {
    expect(validateStagePlan(guide, "scheduled", ok())).toMatchObject({ ok: true, issues: [] });
  });
  it("refuses an empty plan", () => {
    expect(validateStagePlan(guide, "gated", []).ok).toBe(false);
  });
  it("names a round that is in no stage", () => {
    const s = ok();
    s[1]!.roundIds = s[1]!.roundIds.slice(1);
    const v = validateStagePlan(guide, "gated", s);
    expect(v.ok).toBe(false);
    expect(v.issues.join(" ")).toMatch(/not in any stage/);
  });
  it("names a round that is in two stages", () => {
    const s = ok();
    s[1]!.roundIds = [...s[1]!.roundIds, s[0]!.roundIds[0]!];
    expect(validateStagePlan(guide, "gated", s).issues.join(" ")).toMatch(/more than one stage/);
  });
  it("refuses an unknown round id", () => {
    const s = ok();
    s[0]!.roundIds = [...s[0]!.roundIds, "ghost"];
    expect(validateStagePlan(guide, "gated", s).issues.join(" ")).toMatch(/not in the guide/);
  });
  it("refuses blank titles, non-positive lengths, duplicate ids", () => {
    const s = ok();
    s[0]!.title = "  ";
    s[1]!.lengthMin = 0;
    s[1]!.id = s[0]!.id;
    const text = validateStagePlan(guide, "gated", s).issues.join(" | ");
    expect(text).toMatch(/needs a title/);
    expect(text).toMatch(/length/);
    expect(text).toMatch(/same id|unique/i);
  });
  it("requires a provider on a meeting stage", () => {
    const s = ok();
    s[1]!.kind = "meeting";
    expect(validateStagePlan(guide, "gated", s).issues.join(" ")).toMatch(/meeting platform/);
    s[1]!.provider = "zoom";
    expect(validateStagePlan(guide, "gated", s).ok).toBe(true);
  });
  it("combined mode accepts one stage only", () => {
    expect(validateStagePlan(guide, "combined", ok()).ok).toBe(false);
    expect(validateStagePlan(guide, "combined", stagePresets(guide).find((p) => p.id === "later")!.stages).ok).toBe(true);
  });
  it("a competency with two home stages is a warning, not an issue", () => {
    const withComp = guide.rounds.filter((r) => r.competencies.length > 0);
    expect(withComp.length).toBeGreaterThan(1);
    // Put two rounds that share a competency id into different stages by editing the guide copy.
    const g = structuredClone(guide);
    const [a, b] = g.rounds.filter((r) => r.competencies.length > 0);
    b!.competencies[0] = { ...b!.competencies[0]!, id: a!.competencies[0]!.id };
    const s: StageDef[] = [
      { id: "s1", title: "One", roundIds: [a!.id], kind: "ai", lengthMin: 10 },
      { id: "s2", title: "Two", roundIds: g.rounds.map((r) => r.id).filter((id) => id !== a!.id), kind: "ai", lengthMin: 20 },
    ];
    const v = validateStagePlan(g, "gated", s);
    expect(v.ok).toBe(true);
    expect(v.warnings.join(" ")).toMatch(/more than one stage/);
  });
});
