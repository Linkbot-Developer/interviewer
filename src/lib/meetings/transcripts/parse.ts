// Parsers for transcript files a recruiter downloads from a meeting platform (Teams WebVTT, Zoom
// WebVTT, Lark Minutes SRT, plain "Name: text" notes) and the step that turns them into interview turns.

import { TranscriptError, type TranscriptSegment } from "../transcript-types";

const MAX_CHARS = 2_000_000;
const MAX_SEGMENTS = 20_000;
const MAX_TURN_CHARS = 8_000;
const SAMPLE_CHARS = 120;
const MERGE_GAP_MS = 2_000;
const UNKNOWN_SPEAKER = "Speaker";

const MSG_EMPTY = "The transcript file is empty.";
const MSG_TOO_LARGE = `The transcript is too large to import (limit ${MAX_CHARS.toLocaleString("en-US")} characters).`;
const MSG_TOO_MANY = `The transcript has too many segments to import (limit ${MAX_SEGMENTS.toLocaleString("en-US")}).`;
const MSG_UNRECOGNISED = "This file does not look like a meeting transcript. Use a .vtt, .srt or .txt file that includes speaker names.";

const fail = (message: string) => new TranscriptError(message, "bad_ref");

const CLOCK = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/;
const CLOCK_PART = String.raw`(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}`;
const TIMING_LINE = new RegExp(String.raw`^\s*(${CLOCK_PART})\s*-->\s*(${CLOCK_PART})`);
const SNIFF_TIMING = new RegExp(String.raw`\d{1,2}:\d{2}([.,])\d{1,3}\s*-->\s*${CLOCK_PART}`);
const LEADING_CLOCK = /^[[(]?((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s*[-–]?\s+/;
const VOICE_TAG = /<v(?:\.[^\s>]*)*(?:\s+([^<>]*))?>/gi;
const MARKUP_TAG = /<\/?[A-Za-z0-9][^<>]*>/g;
const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

type Utterance = { speaker: string; text: string };
type Role = "interviewer" | "candidate";
type SpeakerSummary = { speaker: string; segments: number; words: number; sample: string };

function parseClock(value: string): number | null {
  const m = CLOCK.exec(value);
  if (!m) return null;
  const [, h = "0", min = "0", s = "0", frac = ""] = m;
  return ((Number(h) * 60 + Number(min)) * 60 + Number(s)) * 1000 + Number(frac.padEnd(3, "0"));
}

/** Strips tags, decodes entities once, collapses whitespace. */
function clean(raw: string): string {
  return raw
    .replace(MARKUP_TAG, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e] ?? e)
    .replace(/\s+/g, " ")
    .trim();
}

/** Enforces the size limit, then drops the BOM and normalises line endings. */
function prepare(text: string): string {
  if (text.length > MAX_CHARS) throw fail(MSG_TOO_LARGE);
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

function countSegment(count: number): void {
  if (count > MAX_SEGMENTS) throw fail(MSG_TOO_MANY);
}

/** "Name: text" with a speaker-shaped name: short, has a letter, not a clock time or a URL. */
function splitSpeaker(text: string): Utterance | null {
  const m = /^([^:：]{1,60}?)\s*(?::(?:\s+|$)|：\s*)([\s\S]*)$/.exec(text);
  if (!m) return null;
  const name = (m[1] ?? "").trim();
  if (!name || !/\p{L}/u.test(name) || name.split(/\s+/).length > 6 || name.includes("//")) return null;
  return { speaker: name, text: (m[2] ?? "").trim() };
}

function labelled(text: string): Utterance {
  return splitSpeaker(text) ?? { speaker: UNKNOWN_SPEAKER, text };
}

/** Splits one cue body into utterances: one per voice tag, or one from a "Name:" prefix. */
function utterances(raw: string): Utterance[] {
  const tags = [...raw.matchAll(VOICE_TAG)];
  if (tags.length === 0) return [labelled(clean(raw))];
  const out: Utterance[] = [];
  const lead = clean(raw.slice(0, tags[0]?.index ?? 0));
  if (lead) out.push(labelled(lead));
  tags.forEach((tag, i) => {
    const from = (tag.index ?? 0) + tag[0].length;
    const to = tags[i + 1]?.index ?? raw.length;
    out.push({ speaker: clean(tag[1] ?? "") || UNKNOWN_SPEAKER, text: clean(raw.slice(from, to)) });
  });
  return out;
}

/** Merges consecutive same-speaker segments that are less than MERGE_GAP_MS apart. */
function mergeAdjacent(segments: TranscriptSegment[]): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && last.speaker === seg.speaker && seg.startMs - (last.endMs ?? last.startMs) < MERGE_GAP_MS) {
      last.text += ` ${seg.text}`;
      if (seg.endMs !== undefined) last.endMs = Math.max(last.endMs ?? seg.endMs, seg.endMs);
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

/** WebVTT or SRT already prepared: a cue is a timing line plus the non-blank lines under it. */
function cuesOf(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let cues = 0;
  let current: { startMs: number; endMs: number; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    for (const u of utterances(current.lines.join("\n"))) {
      if (u.text) segments.push({ speaker: u.speaker, startMs: current.startMs, endMs: current.endMs, text: u.text });
    }
    current = null;
  };
  for (const line of text.split("\n")) {
    const timing = TIMING_LINE.exec(line);
    const startMs = timing ? parseClock(timing[1] ?? "") : null;
    const endMs = timing ? parseClock(timing[2] ?? "") : null;
    if (timing && startMs !== null && endMs !== null) {
      flush();
      countSegment(++cues);
      current = { startMs, endMs, lines: [] };
    } else if (line.trim() === "") {
      flush();
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return mergeAdjacent(segments);
}

/** Plain text already prepared: "Name: text" lines, an optional leading timestamp, other lines continue the last segment. */
function plainOf(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  text.split("\n").forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return;
    const clock = LEADING_CLOCK.exec(line);
    const startMs = clock ? parseClock(clock[1] ?? "") : null;
    const body = clean(clock && startMs !== null ? line.slice(clock[0].length) : line);
    if (!body) return;
    const speakerLine = splitSpeaker(body);
    const last = segments[segments.length - 1];
    if (!speakerLine && last) {
      last.text = `${last.text} ${body}`.trim();
      return;
    }
    countSegment(segments.length + 1);
    const { speaker, text: said } = speakerLine ?? { speaker: UNKNOWN_SPEAKER, text: body };
    segments.push({ speaker, startMs: startMs ?? index * 1000, text: said });
  });
  return mergeAdjacent(segments.filter((s) => s.text));
}

/** WebVTT with Teams voice tags (<v Name>text</v>) or Zoom "Name: text" cue bodies. */
export function parseVtt(text: string): TranscriptSegment[] {
  return cuesOf(prepare(text));
}

/** SRT with a leading "Name: " in the text (Lark Minutes), else "Speaker". */
export function parseSrt(text: string): TranscriptSegment[] {
  return cuesOf(prepare(text));
}

export function parsePlain(text: string): TranscriptSegment[] {
  return plainOf(prepare(text));
}

function sniff(text: string): "vtt" | "srt" | null {
  const head = text.trimStart();
  if (head.startsWith("WEBVTT")) return "vtt";
  const timing = SNIFF_TIMING.exec(head);
  if (!timing) return null;
  return timing[1] === "," ? "srt" : "vtt";
}

/** Picks the parser by extension (.vtt, .srt), else by content; anything else is plain "Name: text". */
export function parseTranscriptFile(fileName: string, content: string): TranscriptSegment[] {
  const text = prepare(content);
  if (text.trim() === "") throw fail(MSG_EMPTY);
  if (text.includes("\u0000")) throw fail(MSG_UNRECOGNISED);

  const ext = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  const format = ext === "vtt" || ext === "srt" ? ext : (sniff(text) ?? "plain");
  const segments = format === "plain" ? plainOf(text) : cuesOf(text);

  const attributable = format !== "plain" || segments.some((s) => s.speaker !== UNKNOWN_SPEAKER);
  if (segments.length === 0 || !attributable) throw fail(MSG_UNRECOGNISED);
  return segments;
}

/** Cuts at `max` UTF-16 units without leaving half a surrogate pair. */
function cut(text: string, max: number): string {
  const end = /[\uD800-\uDBFF]/.test(text.charAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

/** Speakers in order of first appearance, for the recruiter to pick the candidate from. */
export function speakersOf(segments: TranscriptSegment[]): SpeakerSummary[] {
  const bySpeaker = new Map<string, SpeakerSummary>();
  for (const seg of segments) {
    const words = seg.text.split(/\s+/).filter(Boolean).length;
    const entry = bySpeaker.get(seg.speaker);
    if (entry) {
      entry.segments += 1;
      entry.words += words;
    } else {
      bySpeaker.set(seg.speaker, { speaker: seg.speaker, segments: 1, words, sample: cut(seg.text, SAMPLE_CHARS) });
    }
  }
  return [...bySpeaker.values()];
}

/** The candidate's segments become "candidate", all others "interviewer"; same-role neighbours merge. */
export function toTurns(segments: TranscriptSegment[], candidateSpeaker: string): { role: Role; text: string; tMs: number }[] {
  const candidate = candidateSpeaker.trim();
  const grouped: { role: Role; parts: string[]; tMs: number }[] = [];
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    const role = seg.speaker.trim() === candidate ? "candidate" : "interviewer";
    const last = grouped[grouped.length - 1];
    if (last && last.role === role) last.parts.push(text);
    else grouped.push({ role, parts: [text], tMs: seg.startMs });
  }
  return grouped.map(({ role, parts, tMs }) => ({ role, text: capAtWord(parts.join(" ")), tMs }));
}

function capAtWord(text: string): string {
  if (text.length <= MAX_TURN_CHARS) return text;
  const head = cut(text, MAX_TURN_CHARS);
  if (/\s/.test(text.charAt(head.length))) return head.trimEnd();
  let end = head.length;
  while (end > 0 && !/\s/.test(head.charAt(end - 1))) end--;
  return (end > 0 ? head.slice(0, end) : head).trimEnd();
}
