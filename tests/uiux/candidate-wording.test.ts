import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as W from "@/components/candidate/wording";
import { approved, PLACEHOLDERS as ph } from "./candidate-fixtures";
import { readSource, REPO_ROOT } from "./read-source";

describe("the fixture is tied to the approved file", () => {
  it("was copied from the revision that is on disk now", () => {
    const approvedFile = readFileSync(path.join(REPO_ROOT, ".mission/uiux/artifacts/legal/approved-wording.md"));
    expect(approved._source).toBe(`approved-wording.md sha256:${createHash("sha256").update(approvedFile).digest("hex").slice(0, 12)}`);
  });
});

const noContact: W.Ctx = { ...ph, contact: null };
const bullets = (items: readonly string[]) => items.map((item) => `- ${item}`).join("\n");
const lines = (...parts: string[]) => parts.join("\n");

describe("approved wording, rev 4: the source text equals the fixture", () => {
  it("A. notice: AI disclosure, what is captured, signals, not scored, who sees, kept", () => {
    expect(W.AI_INTRO).toBe(approved.A1);
    expect(`${W.CAPTURED[0]!.lead} ${W.CAPTURED[0]!.text}`).toBe(approved.A2);
    expect(`${W.CAPTURED[1]!.lead} ${W.CAPTURED[1]!.text}`).toBe(approved.A3);
    expect(`${W.CAPTURED[2]!.lead} ${W.CAPTURED[2]!.text}`).toBe(approved.A4);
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

  it("C. room: end dialog, delete confirmation, rejoin, paused", () => {
    expect(W.END_DIALOG).toBe(approved.C1);
    expect(`${W.WITHDRAW_QUESTION} ${W.WITHDRAW_CONSEQUENCE}`).toBe(approved.C2);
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
    for (const file of files) for (const text of old) expect(readSource(file), `${file}: ${text}`).not.toContain(text);
  });

  it("every screen with approved text imports it from wording.ts", () => {
    for (const file of files) expect(readSource(file), file).toMatch(/from "(\.\/|@\/components\/candidate\/)wording"/);
  });
});
