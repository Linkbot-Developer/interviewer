import { describe, expect, it } from "vitest";
import { HINT, STATUS, roomView, speakingMoment, withHeard, withText, withVoiced, type Moment } from "@/components/candidate/room-view";
import { joined, renderRoom } from "./candidate-fixtures";
import { readSource } from "./read-source";

const room = readSource("src/components/candidate/room.tsx");

describe("captions follow the phase and never show stale words", () => {
  const settings = { muted: false, blocked: false, soundOn: true };
  const QUESTION = "Hello Priya. Which part of your recent work are you most proud of?";
  const ANSWER = "I led the migration of our component library.";
  const onScreen = (m: Moment, s = settings) => {
    const { announce: _announce, ...visible } = roomView(m, s);
    return JSON.stringify(visible);
  };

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
    expect(room).toMatch(/if \(next\) \{\s*sttRef\.current\?\.stop\(\);\s*setMoment\(\(m\) => withHeard\(m, ""\)\);/);
  });

  it("starts each phase from nothing: the room never keeps a caption outside the moment", () => {
    expect(room).not.toMatch(/useState<string>\(""\)|setCaption|setHeard|setSpoken/);
    expect(room).toContain('enter({ phase: "thinking" })');
    expect(room).toContain("enter(speakingMoment())");
    expect(room).toContain('enter({ phase: "listening", heard: "", question: replyRef.current })');
  });

  it("opens on a connecting state, not an empty caption", () => {
    const html = renderRoom(joined);
    expect(html).toContain(STATUS.connecting);
    expect(html).toContain(HINT.connecting);
    expect(html).not.toContain("Captions appear here");
  });
});
