import { describe, expect, it } from "vitest";
import { readSource } from "./read-source";

describe("what these pages never do", () => {
  const tsx = ["agency-mark", "flow", "lobby", "meeting-consent", "notice-parts", "room", "room-alerts", "room-header", "room-icons", "room-parts", "shell", "stage-pages", "stage-view", "step-line", "terminal-page"].map((f) => `src/components/candidate/${f}.tsx`);
  const ts = ["open-media", "room-signals", "room-view", "stage-map", "stage-time", "turn-stream", "types", "wording"].map((f) => `src/components/candidate/${f}.ts`);
  const files = [...tsx, ...ts];
  const all = [...files, "src/app/i/[token]/page.tsx", "src/app/i/[token]/error.tsx"];

  it("calls no recruiter decision or stage action, and imports nothing from the dashboard", () => {
    for (const file of all) {
      const text = readSource(file);
      expect(text, file).not.toMatch(/advanceStage|holdStage|rejectStage|shortlistStage|decideStage|sendNextLink|inviteApplicant/);
      expect(text, file).not.toMatch(/from "@\/app\/dashboard/);
      expect(text, file).not.toContain("use server");
    }
  });

  it("reads the stage only: page.tsx imports loadStageContext and nothing else from the stage api, and no other file imports it", () => {
    expect(readSource("src/app/i/[token]/page.tsx")).toMatch(/import \{ loadStageContext \} from "@\/lib\/stages\/api";/);
    for (const file of files) expect(readSource(file), file).not.toMatch(/@\/lib\/stages\/api/);
  });

  it("holds no decision in the browser: nothing here posts to a stage route, and the page's only stage call is a read", () => {
    for (const file of files) expect(readSource(file), file).not.toMatch(/fetch\([^)]*stage/i);
    expect(readSource("src/app/i/[token]/page.tsx")).not.toMatch(/\.(insert|update|delete)\(/);
  });

  it("shows no recruiter-side or blind-rater state to a candidate", () => {
    for (const file of all) expect(readSource(file), file).not.toMatch(/blind|rater|\bratings?\b|shortlist|"proceed"|"rejected"/i);
  });

  it("never draws a StageTrack: the candidate's context holds only this stage's title, so there is no track to show", () => {
    for (const file of all) expect(readSource(file), file).not.toMatch(/StageTrack|stageTrack/);
  });

  it("every stage screen takes its text from wording.ts", () => {
    for (const file of ["stage-pages", "stage-view"]) expect(readSource(`src/components/candidate/${file}.tsx`), file).toMatch(/from "\.\/wording"/);
  });

  it("uses only the type, spacing and radius scales", () => {
    for (const file of ["stage-pages", "stage-view"]) {
      const text = readSource(`src/components/candidate/${file}.tsx`);
      expect(text, file).not.toMatch(/\b(?:p|m|px|py|mt|mb|ml|mr|gap|space-y|space-x)-(?:0\.5|1\.5|2\.5|5|7|9|10)\b/);
      expect(text, file).not.toMatch(/text-(?:xs|sm|base|lg|xl|2xl|3xl)\b|rounded-(?:md|lg|xl|2xl)\b/);
    }
  });
});
