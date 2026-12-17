import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeetingRoom } from "@/components/candidate/room";
import { EndConfirm, EndControl, RoomToggle } from "@/components/candidate/room-parts";
import { HINT, STATUS, roomView, speakingMoment, withHeard, withText, withVoiced, type Moment } from "@/components/candidate/room-view";
import type { CandidateConfig, JoinResult } from "@/components/candidate/types";
import { END_DIALOG } from "@/components/candidate/wording";

// The room needs a browser to run, so its markup is rendered once (before any effect) and its phases are tested through the
// pure view model (room-view.ts). e2e/room.spec.ts drives the same behaviour in Chrome.
const root = path.join(import.meta.dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const room = read("src/components/candidate/room.tsx");
const parts = read("src/components/candidate/room-parts.tsx");
const engine = read("src/lib/interview/engine.ts");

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
const buttonTags = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ attrs: m[1]!, name: m[2]!.replace(/<[^>]+>/g, "").trim(), inner: m[2]! }));
const buttons = (html: string) => buttonTags(html).map((b) => b.name);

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
  it("has no text field and no Send or Type instead button in the room", () => {
    const html = render({ stream, audioContext: {} as AudioContext });
    expect(html).not.toMatch(/<textarea|<input|<form|contenteditable/);
    expect(buttons(html)).toEqual(["Mute", "Camera off", "Sound off", "End"]);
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
    for (const gone of ["Keep talking", "Send now", "Done answering", "Sending in", "Send myself", "Your answer is waiting", "Sending your answer"]) expect(room + parts, gone).not.toContain(gone);
    expect(room).toMatch(/onFinal: \(text: string, durationMs: number, receipt\?: string\) => void runTurn\(\{ kind: "answer", text, durationMs, source: "voice", receipt \}\)/);
  });
  it("gives both speech engines the pause scaled by the candidate's extra time", () => {
    expect(room).toContain("const pauseMs = endOfSpeechMs(config.timeFactor);");
    expect(room).toContain("new ServerStt(stream, ctx, handlers, pauseMs)");
    expect(room).toMatch(/new WebSpeechStt\(config\.language, handlers, \{[^}]*pauseMs \}\)/);
  });
});

// The caption glitch the owner reported: while Anna thought, the caption went back to her previous question.
describe("captions follow the phase and never show stale words", () => {
  const settings = { muted: false, blocked: false, soundOn: true };
  const QUESTION = "Hello Priya. Which part of your recent work are you most proud of?";
  const ANSWER = "I led the migration of our component library.";
  /** Everything the room shows on screen (the screen-reader text is checked on its own). */
  const onScreen = (m: Moment, s = settings) => {
    const { announce: _announce, ...visible } = roomView(m, s);
    return JSON.stringify(visible);
  };

  // A whole exchange through the same updates the room makes.
  const speaking = withVoiced(speakingMoment(), QUESTION);
  const answered = withText(speaking, QUESTION, true);
  const listening: Moment = { phase: "listening", heard: "", question: QUESTION };
  const hearing = withHeard(listening, ANSWER);
  const thinking: Moment = { phase: "thinking" };

  it("speaking: the caption is what Anna has said so far, and screen readers get the reply once it is complete", () => {
    expect(roomView(speaking, settings)).toMatchObject({ status: { text: STATUS.speaking }, caption: { who: "anna", text: QUESTION }, announce: "" });
    expect(roomView(answered, settings).announce).toBe(QUESTION);
  });

  it("speaking with the sound off: the caption is the reply as it arrives, not the part a muted voice reached", () => {
    const partial = withText(speakingMoment(), "Hello Priya.");
    expect(roomView(partial, { ...settings, soundOn: false }).caption).toEqual({ who: "anna", text: "Hello Priya." });
    expect(roomView(partial, settings).caption).toEqual({ who: "anna", text: "" });
  });

  it("listening: a listening state, then the candidate's own words, and never Anna's question", () => {
    expect(roomView(listening, settings)).toMatchObject({ status: { tone: "you", text: STATUS.listening }, caption: { who: "hint", text: HINT.listening }, meter: true });
    expect(onScreen(listening)).not.toContain(QUESTION);
    expect(roomView(hearing, settings).caption).toEqual({ who: "you", text: ANSWER });
    expect(onScreen(hearing)).not.toContain(QUESTION);
  });

  it("listening with the sound off keeps the question on screen: captions are then the only way to get it", () => {
    expect(roomView(hearing, { ...settings, soundOn: false })).toMatchObject({ asked: QUESTION, caption: { who: "you", text: ANSWER } });
  });

  it("thinking: only the thinking state, with neither the old question nor the answer", () => {
    const view = roomView(thinking, settings);
    expect(view).toEqual({ status: { tone: "wait", text: STATUS.thinking }, asked: null, caption: { who: "none" }, announce: "", meter: false });
    expect(JSON.stringify(view)).not.toContain(QUESTION);
    expect(JSON.stringify(view)).not.toContain(ANSWER);
  });

  it("drops a late caption or interim result that arrives after its phase ended", () => {
    expect(withVoiced(thinking, "A late sentence.")).toBe(thinking);
    expect(withHeard(thinking, "late words")).toBe(thinking);
    expect(withText(listening, "late text", true)).toBe(listening);
    expect(withHeard(speaking, "words")).toBe(speaking);
  });

  it("adds each spoken sentence once, in order", () => {
    const two = withVoiced(withVoiced(speakingMoment(), "Hello Priya."), "Ready to start?");
    expect(roomView(two, settings).caption).toEqual({ who: "anna", text: "Hello Priya. Ready to start?" });
    expect(withVoiced(two, "Ready to start?")).toBe(two);
  });

  it("muted: no meter and no words, and a way back; blocked: says Anna cannot hear", () => {
    expect(roomView(hearing, { ...settings, muted: true })).toMatchObject({ status: { tone: "muted", text: STATUS.muted }, caption: { who: "hint", text: HINT.muted }, meter: false });
    expect(roomView(hearing, { ...settings, blocked: true })).toMatchObject({ status: { tone: "blocked", text: STATUS.blocked }, caption: { who: "none" }, meter: false });
    // Muting stops the recogniser, which drops the words not yet sent; the room clears them with the same update.
    expect(room).toMatch(/if \(next\) \{\s*sttRef\.current\?\.stop\(\);\s*setMoment\(\(m\) => withHeard\(m, ""\)\);/);
  });

  it("starts each phase from nothing: the room never keeps a caption outside the moment", () => {
    expect(room).not.toMatch(/useState<string>\(""\)|setCaption|setHeard|setSpoken/);
    expect(room).toContain('enter({ phase: "thinking" })');
    expect(room).toContain("enter(speakingMoment())");
    expect(room).toContain('enter({ phase: "listening", heard: "", question: replyRef.current })');
  });

  it("opens on a connecting state, not an empty caption", () => {
    const html = render({ stream, audioContext: {} as AudioContext });
    expect(html).toContain(STATUS.connecting);
    expect(html).toContain(HINT.connecting);
    expect(html).not.toContain("Captions appear here");
  });
});

describe("the call controls", () => {
  it("start unpressed, each with one name and its own icon", () => {
    const tags = buttonTags(render({ stream, audioContext: {} as AudioContext }));
    const toggle = (name: string) => tags.find((b) => b.name === name)!;
    expect(toggle("Mute").attrs).toContain('aria-pressed="false"');
    expect(toggle("Mute").inner).toContain('data-icon="mic"');
    expect(toggle("Camera off").attrs).toContain('aria-pressed="false"');
    expect(toggle("Sound off").attrs).toContain('aria-pressed="false"');
    expect(toggle("End").attrs).toContain('aria-expanded="false"');
    expect(toggle("End").inner).toContain('data-icon="hang-up"');
  });

  it("Mute pressed keeps its name and turns aria-pressed on, the icon to mic-off and the face red", () => {
    const off = buttonTags(renderToStaticMarkup(h(RoomToggle, { kind: "mic", pressed: false, onClick: () => {} })))[0]!;
    const on = buttonTags(renderToStaticMarkup(h(RoomToggle, { kind: "mic", pressed: true, onClick: () => {} })))[0]!;
    expect([off.name, on.name]).toEqual(["Mute", "Mute"]);
    expect(off.attrs).toContain('aria-pressed="false"');
    expect(on.attrs).toContain('aria-pressed="true"');
    expect(off.inner).toContain('data-icon="mic"');
    expect(on.inner).toContain('data-icon="mic-off"');
    expect(on.inner).toContain("bg-danger");
    expect(off.inner).not.toContain("bg-danger");
  });

  it("camera and sound switch their icons the same way; sound off is lit, not red", () => {
    const camera = buttonTags(renderToStaticMarkup(h(RoomToggle, { kind: "camera", pressed: true, onClick: () => {} })))[0]!;
    const sound = buttonTags(renderToStaticMarkup(h(RoomToggle, { kind: "sound", pressed: true, onClick: () => {} })))[0]!;
    expect(camera.inner).toContain('data-icon="cam-off"');
    expect(sound.inner).toContain('data-icon="vol-off"');
    expect(sound.inner).not.toContain("bg-danger");
  });

  it("End is red, says it is open, and its confirmation names the consequence with Keep going first", () => {
    const end = buttonTags(renderToStaticMarkup(h(EndControl, { open: true, onClick: () => {}, buttonRef: null })))[0]!;
    expect(end.name).toBe("End");
    expect(end.attrs).toContain('aria-expanded="true"');
    expect(end.inner).toContain("bg-danger");
    const confirm = renderToStaticMarkup(h(EndConfirm, { onKeepGoing: () => {}, onEnd: () => {}, children: null }));
    expect(confirm).toMatch(/role="group" aria-labelledby="end-question" aria-describedby="end-consequence"/);
    expect(confirm).toContain("End the interview?");
    expect(confirm).toContain(END_DIALOG);
    expect(buttons(confirm)).toEqual(["Keep going", "End interview now"]);
    expect(buttonTags(confirm)[1]!.attrs).toContain("ui-btn-danger");
  });

  it("puts the confirmation behind End, not on screen from the start", () => {
    expect(buttons(render({ stream, audioContext: {} as AudioContext }))).not.toContain("End interview now");
    expect(room).toMatch(/\{confirmEnd && \(\s*<EndConfirm onKeepGoing=\{keepGoing\} onEnd=\{endInterview\}>/);
  });
});

describe("the room's layout rules", () => {
  it("shows one notice at a time: the line waits behind the microphone alert", () => {
    expect(room).toMatch(/const micAlert = /);
    expect(room).toContain("{notice && !micAlert &&");
  });

  it("keeps the interviewer tile contract: tileRef fills a relative, overflow-hidden, min-h-0 box", () => {
    expect(room).toMatch(/<section aria-label="Interviewer video" className=\{`relative [^`]*min-h-0[^`]*overflow-hidden[^`]*`\}>\s*<div ref=\{tileRef\} className="absolute inset-0" \/>/);
  });

  it("keeps every control at least 44px (no compact buttons)", () => {
    expect(room + parts).not.toContain("ui-btn-sm");
    expect(read("src/components/candidate/notice-parts.tsx")).not.toMatch(/size="sm"/);
    expect(parts).toMatch(/const ROUND = "size-12 sm:size-14"/);
  });

  it("caps the caption box on short screens so the tile keeps its space", () => {
    expect(parts).toContain("[@media(max-height:700px)]:max-h-24");
    expect(parts).toContain("[@media(max-height:420px)]:max-h-14");
  });

  it("uses only the type scale and the spacing scale", () => {
    for (const source of [room, parts]) {
      expect(source).not.toMatch(/text-(xs|sm|base|lg|xl|2xl)\b|text-\[|leading-\[|rounded-xl/);
      expect(source).not.toMatch(/\b(p|px|py|pt|pb|mt|mb|gap)-(0\.5|1\.5|2\.5|5|7|10)\b/);
    }
  });
});

describe("the journey header (wave 5)", () => {
  const step = read("src/components/candidate/step-line.tsx");
  const shell = read("src/components/candidate/shell.tsx");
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
