import { describe, expect, it } from "vitest";
import { DEFAULT_PARTS_OPEN, inShort, PART_TITLES } from "@/components/candidate/notice-parts";
import type { CandidateConfig } from "@/components/candidate/types";
import * as W from "@/components/candidate/wording";
import { approved, lobbyHtml, NOTICE_BLOCKS, noticeConfig, noticeCtx as ctx, plainText, squash } from "./candidate-fixtures";
import { readSource } from "./read-source";

const config: CandidateConfig = {
  ...noticeConfig,
  processors: [...noticeConfig.processors, { name: "Your browser's speech service", receives: "your microphone audio", when: "voice" }],
};
const html = lobbyHtml(config);
const text = plainText(html, NOTICE_BLOCKS);

describe("the notice step shows every disclosure before the consent checkbox (approved-wording section L)", () => {
  const consentAt = text.indexOf("I understand that an AI will interview me");

  it("has the consent text", () => {
    expect(consentAt).toBeGreaterThan(0);
    expect(text).toContain(squash(W.consentLabel(ctx)));
  });

  const disclosures: Record<string, string> = {
    "AI, named Anna, animated, software, follow-ups, does not decide (A1)": W.AI_INTRO,
    "audio converted by a speech service, not saved (A2)": `${W.CAPTURED[0]!.lead} ${W.CAPTURED[0]!.text}`,
    "camera on or off only, not sent, recorded or analysed (A3)": `${W.CAPTURED[1]!.lead} ${W.CAPTURED[1]!.text}`,
    "transcript with timestamps (A4)": `${W.CAPTURED[2]!.lead} ${W.CAPTURED[2]!.text}`,
    "session signals and the cannot-see limit (A5)": W.SIGNALS.items[0]!,
    "typed text is readable by the recruiter (A5)": W.SIGNALS.items[1]!,
    "signals change no score (A5)": W.SIGNALS.close,
    "face, appearance, surroundings not scored (A6)": W.NOT_SCORED.items[0]!,
    "accent, voice, age, gender not scored (A6)": W.NOT_SCORED.items[1]!,
    "emotions not measured (A6)": W.NOT_SCORED.items[2]!,
    "pace and fillers are not part of the assessment (A6.4)": W.NOT_SCORED.items[3]!,
    "assessment looks only at answer content (A6)": W.NOT_SCORED.close,
    "recruiters, employer, summary, only a person decides (A7)": W.whoSeesResult(ctx),
    "retention (A8)": W.keptFor(ctx).lead,
    "audit record: invite, decision, log (A8)": W.keptFor(ctx).items[2]!,
    "processors intro, may be outside your country (A9)": W.processorsIntro(ctx),
    "voice-only choice (A10)": W.CHOICE_VOICE,
    "stop and delete (A10)": W.CHOICE_STOP,
    "rights and contact (A10)": W.flat(W.choiceRights(ctx)),
  };
  for (const [name, sentence] of Object.entries(disclosures)) {
    it(name, () => {
      const at = text.indexOf(squash(sentence));
      expect(at, sentence).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(consentAt);
    });
  }

  it("lists each configured processor with what it receives", () => {
    expect(text).toContain("Vercel (hosting) receives everything you send to this site.");
    expect(text).toContain("Your browser's speech service receives your microphone audio.");
  });

  it("offers no way to type the answers: the interview is voice only", () => {
    expect(text).not.toContain(approved["A10.typing"]);
    expect(text).not.toMatch(/type your answers|Not used if you type/i);
  });

  it("states the In short facts above the parts", () => {
    expect(text.indexOf("In short")).toBeGreaterThan(0);
    expect(text.indexOf("In short")).toBeLessThan(text.indexOf("What is captured"));
    expect(text).toContain(W.STOP_CUE);
  });
});

describe("the layered notice meets p1's conditions (section Q1)", () => {
  const disclosures = [...html.matchAll(/<details([^>]*)>\s*<summary>([\s\S]*?)<\/summary>/g)].map((m) => ({ open: /\sopen(=|\s|$)/.test(m[1]!), title: (m[2] ?? "").replace(/<[^>]+>/g, "").trim() }));

  it("1. keeps all five In short facts visible, unchanged, outside any disclosure", () => {
    const short = /<section[^>]*aria-labelledby="in-short"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    expect(short).not.toContain("<details");
    const shortText = plainText(short, "li|p|h[1-6]");
    for (const fact of inShort(ctx)) expect(shortText, fact).toContain(squash(fact));
    expect(inShort(ctx)).toHaveLength(5);
  });

  it("2. keeps 'Your choices' open by default and closes the other five", () => {
    expect(disclosures.map((d) => d.title)).toEqual([...PART_TITLES]);
    expect(disclosures.map((d) => d.open)).toEqual([false, false, false, false, false, true]);
    expect(DEFAULT_PARTS_OPEN).toEqual([false, false, false, false, false, true]);
  });

  it("3. keeps the six approved headings", () => {
    expect([...PART_TITLES]).toEqual(["What is captured", "What is not scored", "Who sees the result", "How long it is kept", "Other companies that process your data", "Your choices"]);
  });

  it("4. puts every part in the DOM and the tab order before the checkbox, with 'Open all parts'", () => {
    const checkbox = html.indexOf('type="checkbox"');
    expect(checkbox).toBeGreaterThan(0);
    for (const title of PART_TITLES) {
      const at = html.indexOf(`>${title}<`);
      expect(at, title).toBeGreaterThan(0);
      expect(at, title).toBeLessThan(checkbox);
    }
    expect(text).toContain("Open all parts");
    expect(text).toContain(squash(W.whoSeesResult(ctx)));
  });

  it("5. leaves the consent text unabridged outside every disclosure; the checkbox is not pre-ticked or gated on the parts", () => {
    expect(plainText(html.slice(html.lastIndexOf("</details>")))).toContain(squash(W.consentLabel(ctx)));
    expect(/<input[^>]*type="checkbox"[^>]*/.exec(html)?.[0]).not.toMatch(/\schecked/);
    const lobby = readSource("src/components/candidate/lobby.tsx");
    expect(lobby).toMatch(/useState\(false\)[\s\S]{0,40}consent|const \[consent, setConsent\] = useState\(false\)/);
    expect(lobby).not.toMatch(/disabled=\{[^}]*(partsOpen|opened|readParts)/);
  });

  it("6. keeps the parts' state in Lobby, above the step switch, so Back returns to the same parts", () => {
    const lobby = readSource("src/components/candidate/lobby.tsx");
    expect(lobby).toMatch(/const \[partsOpen, setPartsOpen\] = useState/);
    expect(lobby.indexOf("partsOpen, setPartsOpen")).toBeLessThan(lobby.indexOf('if (step === "notice")'));
    expect(lobby).toMatch(/<NoticeParts[^>]*open=\{partsOpen\}[^>]*onOpenChange=\{setPartsOpen\}/);
  });

  it("7. does not collapse anything on the meeting consent page", () => {
    expect(readSource("src/components/candidate/meeting-consent.tsx")).not.toMatch(/Disclosure|NoticeParts|<details/);
  });
});

describe("the room has no 'How this works' card (section Q2)", () => {
  const room = readSource("src/components/candidate/room.tsx");
  it("is gone, with its false 'as much time as you need' claim", () => {
    expect(room).not.toContain("How this works");
    expect(room).not.toContain("as much time as you need");
  });
  it("keeps the labels that disclose the AI interviewer", () => {
    expect(room).toContain("Interview with Anna, the AI interviewer, for");
    expect(room).toContain("Anna · AI interviewer");
  });
});
