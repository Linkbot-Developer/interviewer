import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeetingRoom } from "@/components/candidate/room";
import type { CandidateConfig, JoinResult } from "@/components/candidate/types";

// Static checks on the room (the component needs a browser to run). They pin the four r1-f4 fixes so a later edit cannot undo them.
const root = path.join(import.meta.dirname, "..", "..");
const room = readFileSync(path.join(root, "src/components/candidate/room.tsx"), "utf8");
const engine = readFileSync(path.join(root, "src/lib/interview/engine.ts"), "utf8");

describe("a 409 on a voice answer (r1-f4 S1)", () => {
  it("treats it as a refused receipt only when the server says so", () => {
    const constant = /const RECEIPT_REFUSED = "([^"]+)"/.exec(room)?.[1];
    expect(constant).toBeTruthy();
    // The same words start the sentence the server throws for ReceiptRejected, so the two cannot drift apart.
    expect(engine).toContain(`new ReceiptRejected("${constant}`);
    expect(room).toMatch(/receiptRefused[\s\S]{0,400}startsWith\(RECEIPT_REFUSED\)/);
    // Busy or already-answered conflicts still take the wait-and-resync path, so the old branch must not match on the receipt alone.
    expect(room).not.toMatch(/if \(res\.status === 409 && body\.kind === "answer" && body\.receipt\)/);
    expect(room).toMatch(/if \(res\.status === 409 \|\| res\.status === 401\)/);
  });
});

describe("a held answer whose receipt has run out (r1-f4 S2)", () => {
  it("asks the candidate to say it again, and never resends the words as spoken", () => {
    const branch = /if \(receiptRefused && body\.kind === "answer"\) \{([\s\S]*?)\n    \}\n/.exec(room)?.[1] ?? "";
    expect(branch).toContain('setNotice("We could not use that answer. Please say it again.")');
    expect(branch).toContain("return listen();");
    expect(branch).not.toMatch(/runTurn\(/);
    expect(branch).not.toMatch(/receipt:/);
  });
});

// The candidate room is voice and video only: nothing lets a candidate type an answer.
describe("the room is voice and video only", () => {
  const config: CandidateConfig = {
    token: "t".repeat(32),
    agencyName: "Harbour & Finch Recruitment",
    logo: null,
    jobTitle: "Senior Frontend Engineer",
    lengthMinutes: 30,
    timeFactor: 100,
    roundCount: 6,
    language: "en-US",
    languageLabel: "English",
    firstName: "Priya",
    retentionDays: 30,
    privacyContact: null,
    processors: [],
    caps: { ai: true, serverTts: false, serverStt: false, avatar: "local" },
    noticeVersion: "test-version",
  };
  const track = {} as MediaStreamTrack;
  const stream = { getAudioTracks: () => [track], getVideoTracks: () => [track], getTracks: () => [track, track] } as unknown as MediaStream;
  const render = (join: JoinResult | null) => renderToStaticMarkup(h(MeetingRoom, { config, join, brand: null, onEnded: () => {} }));
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, "").trim());

  it("has no text field and no Send or Type instead button in the room", () => {
    const html = render({ stream, audioContext: {} as AudioContext });
    expect(html).not.toMatch(/<textarea|<input|<form|contenteditable/);
    expect(buttons(html)).toEqual(["Mute", "Turn camera off", "Turn sound off", "End"]);
    expect(html).not.toMatch(/Type your answer|Type instead|Use voice/);
  });

  it("keeps captions, so a candidate with the sound off still reads each question", () => {
    expect(render({ stream, audioContext: {} as AudioContext })).toContain('aria-label="Live captions"');
  });

  it("offers only Rejoin after a reload, with no way to continue by typing", () => {
    const html = render(null);
    expect(buttons(html)).toEqual(["Rejoin interview"]);
    expect(html).not.toMatch(/<textarea|<input|<form/);
  });

  it("never sends a typed answer", () => {
    expect(room).not.toMatch(/source: "text"|"text"\s*\|\s*"voice"|"voice"\s*\|\s*"text"/);
    expect(room).not.toContain("allowText");
  });

  it("stops at a fix-it alert, not a typing fallback, when recognition or the microphone fails", () => {
    expect(room).toContain('onError: () => block("recognition")');
    expect(room).toContain('else block("recognition");');
    expect(room).toContain('const onMicEnded = () => block("microphone");');
    // A rejoin without a microphone stays on the rejoin screen; the room never opens without one.
    expect(room).not.toMatch(/setSession\(\{[^}]*stream: null/);
  });
});

describe("a spoken answer is sent by the pause that ends it", () => {
  it("offers nothing to confirm: no countdown, no hold, no Done answering, no opt-out", () => {
    for (const gone of ["Keep talking", "Send now", "Done answering", "Sending in", "Send myself", "Your answer is waiting", "Sending your answer"]) expect(room, gone).not.toContain(gone);
    expect(room).toMatch(/onFinal: \(text: string, durationMs: number, receipt\?: string\) => void runTurn\(\{ kind: "answer", text, durationMs, source: "voice", receipt \}\)/);
  });
  it("gives both speech engines the pause scaled by the candidate's extra time", () => {
    expect(room).toContain("const pauseMs = endOfSpeechMs(config.timeFactor);");
    expect(room).toContain("new ServerStt(stream, ctx, handlers, pauseMs)");
    expect(room).toMatch(/new WebSpeechStt\(config\.language, handlers, \{[^}]*pauseMs \}\)/);
  });
});

describe("mute and camera buttons (r1-f4 S4)", () => {
  it("say what pressing does by changing the label in one button, and carry no aria-pressed", () => {
    expect(room).not.toMatch(/aria-pressed=/);
    expect(room).toContain('label={muted ? "Unmute" : "Mute"}');
    expect(room).toContain('label={cameraOn ? "Turn camera off" : "Turn camera on"}');
  });
});

// Wave 5 (owner priority): the room has one focal point, one state line and one quiet End.
describe("the room, simplified (wave 5)", () => {
  it("shows the state as an icon and a word, in the one live region", () => {
    expect(room).toMatch(/const stateIcon: IconName =/);
    expect(room).toMatch(/<p className="text-callout flex items-center gap-2" role="status">\s*<Icon name=\{stateIcon\} size=\{20\} \/>\s*\{status\}/);
  });

  it("shows one notice at a time: the line waits behind the microphone alert", () => {
    expect(room).toMatch(/const micAlert = /);
    expect(room).toContain("{notice && !micAlert &&");
  });

  it("keeps the interviewer tile contract: tileRef, overflow-hidden, min-h-0", () => {
    expect(room).toMatch(/<section className=\{`relative min-h-0 flex-1 overflow-hidden [^`]*`\} aria-label="Interviewer video">\s*<div ref=\{tileRef\} className="absolute inset-0" \/>/);
  });

  it("puts the answer actions under the question and End last and quiet", () => {
    const footer = /<footer[\s\S]*<\/footer>/.exec(room)?.[0] ?? "";
    expect(footer).not.toContain("Done answering");
    expect(footer).not.toContain("Keep talking");
    expect(footer.lastIndexOf('className="ui-btn ui-btn-quiet')).toBeGreaterThan(footer.indexOf("Turn sound"));
    expect(footer).toContain("ui-btn-danger");
  });

  it("keeps every room control 44px on a mouse (no compact buttons) and gives them a border under increased contrast (r1 w5 M1, S3)", () => {
    expect(room).not.toContain("ui-btn-sm");
    expect(readFileSync(path.join(root, "src/components/candidate/notice-parts.tsx"), "utf8")).not.toMatch(/size="sm"/);
    expect(room).toMatch(/function RoomButton[\s\S]*className="ui-btn contrast-more:border-room-edge"/);
  });

  it("keeps End at the right edge even when the controls wrap (r1 w5 S2)", () => {
    expect(room).toMatch(/className="ui-btn ui-btn-quiet ml-auto[^"]*" onClick=\{\(\) => setConfirmEnd\(true\)\}/);
    expect(/<footer[^>]*className="([^"]*)"/.exec(room)?.[1]).not.toContain("justify-between");
  });

  it("caps the question box on short screens so the tile keeps its space (r1 w5 S1)", () => {
    expect(room).toContain("[@media(max-height:700px)]:max-h-20");
    expect(room).toContain("[@media(max-height:420px)]:max-h-14");
  });

  it("uses only the type scale and the spacing scale", () => {
    expect(room).not.toMatch(/text-(xs|sm|base|lg|xl|2xl)\b|text-\[|leading-\[|rounded-xl/);
    expect(room).not.toMatch(/\b(p|px|py|mt|mb|gap)-(0\.5|1\.5|2\.5|5|7|10)\b/);
  });
});

describe("the journey header (wave 5)", () => {
  const step = readFileSync(path.join(root, "src/components/candidate/step-line.tsx"), "utf8");
  const shell = readFileSync(path.join(root, "src/components/candidate/shell.tsx"), "utf8");
  it("names three steps: Notice, Device check, Interview", () => {
    expect(step).toContain('["Notice", "Device check", "Interview"]');
    expect(step).toMatch(/Step \{step\} of \{of\}: \{label\}/);
  });
  it("sits in every light screen's header, with the skip link and one main landmark", () => {
    expect(shell).toContain("<StepLine");
    expect(shell).toContain('href="#main"');
    expect((shell.match(/<main|as="main"/g) ?? []).length).toBe(1);
  });
});
