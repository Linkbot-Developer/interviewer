import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StageTrack, stageTrack, type TrackStage } from "@/components/ui/stage-track";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";
import { contrast } from "@/components/ui/accent";
import { DecisionChip } from "@/components/status";
import type { StageDecision, StageState } from "@/lib/stages/types";

// Multi-stage interviews, foundation pieces (spec .mission/uiux/artifacts/stages-ui/spec.md sections 3 and 4).

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const root = path.resolve(import.meta.dirname, "../..");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
const design = readFileSync(path.join(root, "DESIGN.md"), "utf8");

describe("StageTrack", () => {
  const stages: TrackStage[] = [
    { title: "Screen", state: "done" },
    { title: "Deep dive", state: "current" },
    { title: "Final", state: "upcoming" },
    { title: "Extra", state: "closed" },
  ];
  const out = html(h(StageTrack, { stages, label: "Stage 2 of 4 · Deep dive" }));

  it("is a list named Stages with one item per stage", () => {
    expect(out).toContain('<ol aria-label="Stages"');
    expect(out.match(/<li /g)).toHaveLength(4);
  });

  it("says each stage in words for screen readers", () => {
    expect(out).toContain("Stage 1, Screen, done");
    expect(out).toContain("Stage 2, Deep dive, current");
    expect(out).toContain("Stage 3, Final, not started");
    expect(out).toContain("Stage 4, Extra, will not happen");
  });

  it("marks only the current step with aria-current", () => {
    expect(out.match(/aria-current="step"/g)).toHaveLength(1);
    expect(out).toMatch(/data-state="current"[^>]*aria-current="step"|aria-current="step"[^>]*data-state="current"/);
  });

  it("shows the label beside the track and hides the shapes from assistive technology", () => {
    expect(out).toContain("Stage 2 of 4 · Deep dive");
    expect(out.match(/<svg aria-hidden/g)).toHaveLength(4);
  });

  it("draws a different shape for each state, so no state is colour alone", () => {
    const shape = (state: TrackStage["state"]) => html(h(StageTrack, { stages: [{ title: "x", state }], label: "x" })).match(/<svg.*<\/svg>/)![0];
    const shapes = (["done", "current", "upcoming", "closed"] as const).map(shape);
    expect(new Set(shapes).size).toBe(4);
    expect(shape("done")).toContain("<path"); // tick
    expect(shape("closed")).toContain("M7.2 7.2"); // cross
    expect(shape("current")).toContain('fill="currentColor"'); // dot
    expect(shape("upcoming")).not.toContain("<path"); // empty ring
  });

  it("is drawn with strokes, so forced-colors mode keeps it", () => {
    expect(out).toContain('stroke="currentColor"');
    expect(out).toContain('fill="none"');
  });

  it("renders nothing for an empty list", () => {
    expect(html(h(StageTrack, { stages: [], label: "" }))).toBe("");
  });

  it("uses text colours that pass: done ok, current accent ink, others ink 3, on the canvas", () => {
    expect(contrast("#1d7a46", "#f5f5f7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#68686d", "#f5f5f7")).toBeGreaterThanOrEqual(4.5);
    expect(css).toMatch(/\.ui-stage-step\[data-state="done"\]\s*\{\s*color:\s*var\(--color-ok\)/);
    expect(css).toMatch(/\.ui-stage-step\[data-state="current"\]\s*\{\s*color:\s*var\(--accent-ink\)/);
  });
});

describe("stageTrack: from stage states to a track and a label", () => {
  const mk = (...states: StageState[]) => states.map((state, i) => ({ n: i + 1, title: `S${i + 1}`, state }));
  const of = (...states: StageState[]) => stageTrack(mk(...states)).stages.map((s) => s.state);
  const label = (...states: StageState[]) => stageTrack(mk(...states)).label;

  it("nothing started: the first stage is current, the rest upcoming", () => {
    expect(of("planned", "planned", "planned")).toEqual(["current", "upcoming", "upcoming"]);
    expect(label("planned", "planned", "planned")).toBe("Stage 1 of 3 · S1");
  });

  it("open or started stage is current; earlier ones are done", () => {
    expect(of("advanced", "started", "planned")).toEqual(["done", "current", "upcoming"]);
    expect(label("advanced", "open", "planned")).toBe("Stage 2 of 3 · S2");
  });

  it("a completed stage waits for the recruiter: it stays current", () => {
    expect(of("completed", "planned", "planned")).toEqual(["current", "upcoming", "upcoming"]);
  });

  it("after an advance the next planned stage becomes current", () => {
    expect(of("advanced", "planned", "planned")).toEqual(["done", "current", "upcoming"]);
  });

  it("held stays current; shortlisted at the end is done", () => {
    expect(of("advanced", "held")).toEqual(["done", "current"]);
    expect(of("advanced", "shortlisted")).toEqual(["done", "done"]);
    expect(label("advanced", "shortlisted")).toBe("Stage 2 of 2 · S2");
  });

  it("a rejection is done and every stage after it is closed", () => {
    expect(of("advanced", "rejected", "planned")).toEqual(["done", "done", "closed"]);
    expect(label("advanced", "rejected", "planned")).toBe("Stage 2 of 3 · S2");
  });

  it("a cancelled stage is closed", () => {
    expect(of("advanced", "cancelled")).toEqual(["done", "closed"]);
  });

  it("a missed stage is current and the label says Missed", () => {
    expect(of("advanced", "missed", "planned")).toEqual(["done", "current", "upcoming"]);
    expect(label("advanced", "missed", "planned")).toBe("Stage 2 of 3 · S2 · Missed");
  });

  it("sorts by n and keeps titles", () => {
    const r = stageTrack([
      { n: 2, title: "B", state: "planned" },
      { n: 1, title: "A", state: "completed" },
    ]);
    expect(r.stages.map((s) => s.title)).toEqual(["A", "B"]);
  });

  it("an empty plan gives an empty label", () => {
    expect(stageTrack([])).toEqual({ stages: [], label: "" });
  });
});

describe("StatusChip: the stage statuses", () => {
  const want: [StatusKey, string, string][] = [
    ["advanced", "Advanced", "ui-tone-ok"],
    ["missed", "Missed", "ui-tone-attention"],
    ["cancelled", "Cancelled", ""],
    ["scheduled", "Scheduled", "ui-tone-info"],
    ["link_sent", "Link sent", ""],
  ];
  it.each(want)("%s is an icon and the word %s", (key, word, tone) => {
    const out = html(h(StatusChip, { status: key }));
    expect(out).toContain(word);
    expect(out).toContain("<svg");
    if (tone) expect(out).toContain(tone);
    else expect(out).not.toContain("ui-tone-");
  });
});

describe("the stored decision 'proceed'", () => {
  const chip = (d: Parameters<typeof DecisionChip>[0]["decision"]) => html(h(DecisionChip, { decision: d }));
  it("reads 'Advanced' with an arrow icon and the ok tone", () => {
    const out = html(h(StatusChip, { status: "proceed" }));
    expect(out).toContain("Advanced");
    expect(out).toContain("<svg");
    expect(out).toContain("ui-tone-ok");
  });
  it("is the same family as shortlist but never reads the same (different word and shape)", () => {
    const a = chip("proceed");
    const b = chip("shortlist");
    expect(a).toContain("ui-tone-ok");
    expect(b).toContain("ui-tone-ok");
    expect(a).toContain("Advanced");
    expect(b).toContain("Shortlisted");
    expect(a.match(/<svg.*<\/svg>/)![0]).not.toBe(b.match(/<svg.*<\/svg>/)![0]);
  });
  it("the decision chip still shows the other values and 'No decision yet'", () => {
    expect(chip("hold")).toContain("On hold");
    expect(chip("reject")).toContain("Rejected");
    expect(chip(null)).toContain("No decision yet");
  });
  it("covers every stored stage decision", () => {
    const all: StageDecision[] = ["proceed", "hold", "reject", "shortlist"];
    for (const d of all) expect(chip(d)).toContain("<svg");
  });
});

describe("DESIGN.md matches globals.css", () => {
  const hexes = (s: string) => new Set([...s.matchAll(/#[0-9a-fA-F]{6,8}\b/g)].map((m) => m[0].toLowerCase()));
  it("names every hex colour that globals.css uses", () => {
    const missing = [...hexes(css)].filter((c) => !hexes(design).has(c));
    expect(missing).toEqual([]);
  });
  it("names every fixed px radius of globals.css (segment 8px included)", () => {
    const radii = new Set([...css.matchAll(/border-radius:\s*(\d+)px/g)].map((m) => `${m[1]}px`));
    for (const r of radii) expect(design, `radius ${r}`).toContain(`"${r}"`);
    expect(design).toContain('segment: "8px"');
  });
});
