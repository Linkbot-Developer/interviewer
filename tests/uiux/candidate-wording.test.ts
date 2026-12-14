import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Lobby } from "@/components/candidate/lobby";
import { DEFAULT_PARTS_OPEN, inShort, PART_TITLES } from "@/components/candidate/notice-parts";
import type { CandidateConfig } from "@/components/candidate/types";
import * as W from "@/components/candidate/wording";

// The fixture is copied from .mission/uiux/artifacts/legal/approved-wording.md (rev 4): the text under APPROVED, with the
// placeholders left in. If the approved file changes, regenerate the fixture and update wording.ts in the same change;
// the first test below fails until the fixture's _source hash matches the file.
const approved = JSON.parse(readFileSync(path.join(import.meta.dirname, "candidate-wording.fixture.json"), "utf8")) as Record<string, string>;
const approvedFile = readFileSync(path.join(import.meta.dirname, "..", "..", ".mission/uiux/artifacts/legal/approved-wording.md"));

describe("the fixture is tied to the approved file", () => {
  it("was copied from the revision that is on disk now", () => {
    expect(approved._source).toBe(`approved-wording.md sha256:${createHash("sha256").update(approvedFile).digest("hex").slice(0, 12)}`);
  });
});

const ph: W.Ctx = { agency: "{agency}", days: "{N}", contact: "{contact}", provider: "{Provider}" };
const noContact: W.Ctx = { ...ph, contact: null };
const bullets = (items: readonly string[]) => items.map((item) => `- ${item}`).join("\n");
const lines = (...parts: string[]) => parts.join("\n");

describe("approved wording, rev 4: the source text equals the fixture", () => {
  it("A. notice: AI disclosure, what is captured, signals, not scored, who sees, kept", () => {
    expect(W.AI_INTRO).toBe(approved.A1);
    expect(`${W.CAPTURED[0]!.lead} ${W.CAPTURED[0]!.text}`).toBe(approved.A2);
    expect(`${W.CAPTURED[1]!.lead} ${W.CAPTURED[1]!.text}`).toBe(approved.A3);
    expect(`${W.CAPTURED[2]!.lead} ${W.CAPTURED[2]!.text}`).toBe(approved.A4);
    // The fixture keeps the blank line the approved file has between the list and the closing sentence.
    expect(lines(`${W.SIGNALS.lead} ${W.SIGNALS.text}`, bullets(W.SIGNALS.items), "", W.SIGNALS.close)).toBe(approved.A5);
    expect(bullets(W.NOT_SCORED.items.slice(0, 3))).toBe(approved["A6.list"]);
    expect(`- ${W.NOT_SCORED.items[3]!}`).toBe(approved["A6.4"]);
    expect(W.NOT_SCORED.close).toBe(approved["A6.close"]);
    expect(W.whoSeesResult(ph)).toBe(approved.A7);
    const kept = W.keptFor(ph);
    expect(lines(kept.lead, kept.intro, bullets(kept.items))).toBe(approved.A8);
  });

  it("A10. your choices, with and without a contact", () => {
    expect(W.CHOICE_VOICE).toBe(approved["A10.voice"]);
    expect(W.CHOICE_TYPING).toBe(approved["A10.typing"]);
    expect(W.CHOICE_STOP).toBe(approved["A10.stop"]);
    expect(W.flat(W.choiceRights(ph))).toBe(approved["A10.rights"]);
    expect(W.flat(W.choiceRights(noContact)).endsWith(approved["A10.fallback"]!)).toBe(true);
  });

  it("A11. the consent names the AI assessment", () => {
    expect(W.consentLabel(ph)).toBe(approved.A11);
    expect(W.consentLabel(ph)).toContain("assessed by AI against this role's criteria");
  });

  it("O. the stop cue restates the stop bullet and points at the kept heading", () => {
    expect(W.STOP_CUE).toBe(approved["O.stopcue"]);
  });

  it("B. device check: what joining does", () => {
    expect(W.JOIN_ONCE).toBe(approved.B);
  });

  it("C. room: end dialog, delete confirmation, speech recognition, rejoin, paused", () => {
    expect(W.END_DIALOG).toBe(approved.C1);
    expect(`${W.WITHDRAW_QUESTION} ${W.WITHDRAW_CONSEQUENCE}`).toBe(approved.C2);
    expect(W.NO_SPEECH_RECOGNITION.typingNotAllowed).toBe(approved["C3.notype"]);
    expect(W.NO_SPEECH_RECOGNITION.typingAllowed).toBe(approved["C3.type"]);
    expect(W.REJOIN).toBe(approved["O.rejoin"]);
    expect(W.PAUSED).toBe(approved["O.paused"]);
  });

  it("D. closing page: reason lines, next step (D-2), retention and rights", () => {
    expect(W.CLOSING.completed).toBe(approved["D1.completed"]);
    expect(W.CLOSING.candidate_ended).toBe(approved["D1.candidate_ended"]);
    expect(W.CLOSING.time_limit).toBe(approved["D1.time_limit"]);
    expect(W.CLOSING.connection_lost).toBe(approved["D1.connection_lost"]);
    expect(W.nextSteps(ph)).toBe(approved.D2);
    expect(W.flat(W.retentionAndRights(ph))).toBe(approved.D3);
    expect(W.flat(W.retentionAndRights(noContact))).toContain("contact the recruiter at {agency}.");
  });

  it("E. withdrawn pages for an AI interview and for a meeting interview", () => {
    expect(W.withdrawnAi(ph).join("\n")).toBe(approved.E1);
    expect(W.withdrawnMeeting(ph).join("\n")).toBe(approved.E2);
    expect(W.WITHDRAWN_TITLE).toBe("Your data has been deleted");
  });

  it("F. link states and the contact line on every terminal page", () => {
    expect(W.LINK.used.text(ph)).toContain("If that was you and you were disconnected for less than 2 minutes, open it again in the same browser. Otherwise ask the recruiter at {agency} for a new link.");
    expect(W.flat(W.terminalContact(noContact))).toBe(approved["A10.fallback"]);
    expect(W.flat(W.terminalContact(ph))).toBe("Contact {agency}: {contact}");
  });

  it("G. meeting consent: heading, the seven bullets for both provider groups, decline, status lines", () => {
    expect(W.MEETING_HEADING).toBe(approved.G1);
    const names = ["{names, separated by “; ”}"];
    const recording = W.meetingPoints(ph, true, names).map(W.flat);
    const transcription = W.meetingPoints(ph, false, names).map(W.flat);
    expect(recording).toHaveLength(7);
    expect(recording[0]).toBe(approved["G2.1"]);
    expect(recording[1]).toBe(approved["G2.2"]);
    expect(recording[2]).toBe(approved["G2.3"]);
    expect(recording[3]).toBe(approved["G2.4.recording"]);
    expect(transcription[3]).toBe(approved["G2.4.transcription"]);
    expect(recording[4]).toBe(approved["G2.5"]);
    expect(recording[5]).toBe(approved["G2.6"]);
    expect(recording[6]).toBe(approved["G2.7"]);
    expect(W.flat(W.meetingDecline(ph))).toBe(approved.G3);
    const status = W.meetingStatus(ph);
    expect(status.pending).toBe(approved["G4.pending"]);
    expect(status.agreed).toBe(approved["G4.agreed"]);
    expect(status.declined).toBe(approved["G4.declined"]);
  });

  it("G2.6 is left out only when there are no processors", () => {
    expect(W.meetingPoints(ph, true, [])).toHaveLength(6);
  });

  it("G4 names the recruiter at the agency when no contact is set", () => {
    expect(W.meetingStatus(noContact).agreed).toContain("After that, contact the recruiter at {agency}.");
  });

  it("H. the candidate error page no longer claims answers are saved", () => {
    expect(W.ERROR_CANDIDATE).toBe(approved["H.candidate"]);
    expect(W.ERROR_CANDIDATE).not.toMatch(/saved|lost/i);
  });
});

describe("the components use the approved text, not their own copy", () => {
  const root = path.join(import.meta.dirname, "..", "..");
  const src = (file: string) => readFileSync(path.join(root, file), "utf8");
  const files = ["src/components/candidate/lobby.tsx", "src/components/candidate/flow.tsx", "src/components/candidate/meeting-consent.tsx", "src/components/candidate/room.tsx", "src/app/i/[token]/error.tsx"];

  it("none of the superseded sentences is left in the candidate files", () => {
    const old = [
      "We keep no audio or video",
      "They will contact you directly",
      "Your answers so far are saved",
      "Nothing you entered was lost",
      "Everything you said up to that point was saved",
      "can see only that an interview was started and withdrawn",
      "Delete everything you said",
      "Video-derived signals",
      "and I agree to my answers being transcribed",
    ];
    for (const file of files) for (const text of old) expect(src(file), `${file}: ${text}`).not.toContain(text);
  });

  it("every screen with approved text imports it from wording.ts", () => {
    for (const file of files) expect(src(file), file).toMatch(/from "(\.\/|@\/components\/candidate\/)wording"/);
  });
});

const config: CandidateConfig = {
  token: "t".repeat(32),
  agencyName: "Harbour & Finch Recruitment",
  logo: null,
  jobTitle: "Senior Frontend Engineer",
  lengthMinutes: 30,
  timeFactor: 100,
  allowText: false,
  roundCount: 6,
  language: "en-US",
  languageLabel: "English",
  firstName: "Priya",
  retentionDays: 30,
  privacyContact: "privacy@harbourfinch.example",
  processors: [
    { name: "Vercel (hosting)", receives: "everything you send to this site", when: "always" },
    { name: "Your browser's speech service", receives: "your microphone audio", when: "voice" },
  ],
  caps: { ai: true, serverTts: false, serverStt: false, avatar: "local" },
  noticeVersion: "test-version",
};

describe("the notice step shows every disclosure before the consent checkbox (approved-wording section L)", () => {
  const html = renderToStaticMarkup(h(Lobby, { config, onJoined: () => {}, onUnavailable: () => {} }));
  const squash = (s: string) => s.replace(/\s+/g, " ");
  const text = squash(html.replace(/<\/(li|p|h[1-6]|summary|div|label|section|ul|button)>/g, "$& ").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  const consentAt = text.indexOf("I understand that an AI will interview me");
  const ctx: W.Ctx = { agency: config.agencyName, days: 30, contact: config.privacyContact };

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

  it("states the In short facts above the parts", () => {
    expect(text.indexOf("In short")).toBeGreaterThan(0);
    expect(text.indexOf("In short")).toBeLessThan(text.indexOf("What is captured"));
    expect(text).toContain(W.STOP_CUE);
  });
});

// p1 verdict, approved-wording.md section Q1 (rev 5): the notice parts may be collapsed by default under these conditions.
describe("the layered notice meets p1's conditions (section Q1)", () => {
  const root = path.join(import.meta.dirname, "..", "..");
  const src = (file: string) => readFileSync(path.join(root, file), "utf8");
  const html = renderToStaticMarkup(h(Lobby, { config, onJoined: () => {}, onUnavailable: () => {} }));
  const squash = (s: string) => s.replace(/\s+/g, " ");
  const plain = squash(html.replace(/<\/(li|p|h[1-6]|summary|div|label|section|ul|button)>/g, "$& ").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  const ctx: W.Ctx = { agency: config.agencyName, days: 30, contact: config.privacyContact };
  const disclosures = [...html.matchAll(/<details([^>]*)>\s*<summary>([\s\S]*?)<\/summary>/g)].map((m) => ({ open: /\sopen(=|\s|$)/.test(m[1]!), title: (m[2] ?? "").replace(/<[^>]+>/g, "").trim() }));

  it("1. keeps all five In short facts visible, unchanged, outside any disclosure", () => {
    const short = /<section[^>]*aria-labelledby="in-short"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    expect(short).not.toContain("<details");
    const shortText = squash(short.replace(/<\/(li|p|h[1-6])>/g, "$& ").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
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
    expect(plain).toContain("Open all parts");
    // The closed parts still hold their text, so a screen reader reaches it once opened and a print or find-in-page sees it.
    expect(plain).toContain(squash(W.whoSeesResult(ctx)));
  });

  it("5. leaves the consent text unabridged outside every disclosure; the checkbox is not pre-ticked or gated on the parts", () => {
    const afterLast = html.slice(html.lastIndexOf("</details>"));
    expect(squash(afterLast.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"))).toContain(squash(W.consentLabel(ctx)));
    expect(/<input[^>]*type="checkbox"[^>]*/.exec(html)?.[0]).not.toMatch(/\schecked/);
    const lobby = src("src/components/candidate/lobby.tsx");
    expect(lobby).toMatch(/useState\(false\)[\s\S]{0,40}consent|const \[consent, setConsent\] = useState\(false\)/);
    expect(lobby).not.toMatch(/disabled=\{[^}]*(partsOpen|opened|readParts)/);
  });

  it("6. keeps the parts' state in Lobby, above the step switch, so Back returns to the same parts", () => {
    const lobby = src("src/components/candidate/lobby.tsx");
    expect(lobby).toMatch(/const \[partsOpen, setPartsOpen\] = useState/);
    expect(lobby.indexOf("partsOpen, setPartsOpen")).toBeLessThan(lobby.indexOf('if (step === "notice")'));
    expect(lobby).toMatch(/<NoticeParts[^>]*open=\{partsOpen\}[^>]*onOpenChange=\{setPartsOpen\}/);
  });

  it("7. does not collapse anything on the meeting consent page", () => {
    const meeting = src("src/components/candidate/meeting-consent.tsx");
    expect(meeting).not.toMatch(/Disclosure|NoticeParts|<details/);
  });
});

describe("the room has no 'How this works' card (section Q2)", () => {
  const room = readFileSync(path.join(import.meta.dirname, "..", "..", "src/components/candidate/room.tsx"), "utf8");
  it("is gone, with its false 'as much time as you need' claim", () => {
    expect(room).not.toContain("How this works");
    expect(room).not.toContain("as much time as you need");
  });
  it("keeps the labels that disclose the AI interviewer", () => {
    expect(room).toContain("Interview with Anna, the AI interviewer, for");
    expect(room).toContain("Anna · AI interviewer");
  });
});
