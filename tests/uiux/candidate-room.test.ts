import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EndConfirm, EndControl, RoomToggle } from "@/components/candidate/room-parts";
import { END_DIALOG } from "@/components/candidate/wording";
import { joined, renderRoom } from "./candidate-fixtures";
import { readSource } from "./read-source";

const room = readSource("src/components/candidate/room.tsx");
const parts = readSource("src/components/candidate/room-parts.tsx");
const engine = readSource("src/lib/interview/engine.ts");

const buttonTags = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ attrs: m[1]!, name: m[2]!.replace(/<[^>]+>/g, "").trim(), inner: m[2]! }));
const buttons = (html: string) => buttonTags(html).map((b) => b.name);

describe("a 409 on a voice answer (r1-f4 S1)", () => {
  it("treats it as a refused receipt only when the server says so", () => {
    const constant = /const RECEIPT_REFUSED = "([^"]+)"/.exec(room)?.[1];
    expect(constant).toBeTruthy();
    expect(engine).toContain(`new ReceiptRejected("${constant}`);
    expect(room).toMatch(/receiptRefused[\s\S]{0,400}startsWith\(RECEIPT_REFUSED\)/);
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

describe("the room is voice and video only", () => {
  it("has no text field and no Send or Type instead button in the room", () => {
    const html = renderRoom(joined);
    expect(html).not.toMatch(/<textarea|<input|<form|contenteditable/);
    expect(buttons(html)).toEqual(["Mute", "Camera off", "Sound off", "End"]);
    expect(html).not.toMatch(/Type your answer|Type instead|Use voice/);
  });

  it("keeps captions, so a candidate with the sound off still reads each question", () => {
    expect(renderRoom(joined)).toContain('aria-label="Live captions"');
  });

  it("offers only Rejoin after a reload, with no way to continue by typing", () => {
    const html = renderRoom(null);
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

describe("the call controls", () => {
  const toggle = (kind: "mic" | "camera" | "sound", pressed: boolean) => buttonTags(renderToStaticMarkup(h(RoomToggle, { kind, pressed, onClick: () => {} })))[0]!;

  it("start unpressed, each with one name and its own icon", () => {
    const tags = buttonTags(renderRoom(joined));
    const named = (name: string) => tags.find((b) => b.name === name)!;
    expect(named("Mute").attrs).toContain('aria-pressed="false"');
    expect(named("Mute").inner).toContain('data-icon="mic"');
    expect(named("Camera off").attrs).toContain('aria-pressed="false"');
    expect(named("Sound off").attrs).toContain('aria-pressed="false"');
    expect(named("End").attrs).toContain('aria-expanded="false"');
    expect(named("End").inner).toContain('data-icon="hang-up"');
  });

  it("Mute pressed keeps its name and turns aria-pressed on, the icon to mic-off and the face red", () => {
    const off = toggle("mic", false);
    const on = toggle("mic", true);
    expect([off.name, on.name]).toEqual(["Mute", "Mute"]);
    expect(off.attrs).toContain('aria-pressed="false"');
    expect(on.attrs).toContain('aria-pressed="true"');
    expect(off.inner).toContain('data-icon="mic"');
    expect(on.inner).toContain('data-icon="mic-off"');
    expect(on.inner).toContain("bg-danger");
    expect(off.inner).not.toContain("bg-danger");
  });

  it("camera and sound switch their icons the same way; sound off is lit, not red", () => {
    const camera = toggle("camera", true);
    const sound = toggle("sound", true);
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
    expect(buttons(renderRoom(joined))).not.toContain("End interview now");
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
    expect(readSource("src/components/candidate/notice-parts.tsx")).not.toMatch(/size="sm"/);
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
  const step = readSource("src/components/candidate/step-line.tsx");
  const shell = readSource("src/components/candidate/shell.tsx");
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
