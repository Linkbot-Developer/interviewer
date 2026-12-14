/** Pure helpers for the transcript: what to say about where a turn came from, and which words to mark. */

export type TurnSource = "voice" | "text" | "device" | null;

/**
 * The caption after a candidate's name, only for a source that is not the default for this interview.
 * The strings come from sysdesign (p2-provenance): nothing may present `device` as checked by the server.
 */
export function provenanceCaption(source: TurnSource, defaultSource: "voice" | "text"): string | null {
  if (!source || source === defaultSource) return null;
  if (source === "device") return "Transcribed on the candidate's device, not checked by the server";
  if (source === "voice") return "Transcribed by the server";
  return "Typed by the candidate";
}

/** One line for the transcript bar when any candidate turn was transcribed on the candidate's device. */
export function transcriptBarNote(lines: { role: "interviewer" | "candidate"; source: TurnSource }[]): string | null {
  return lines.some((l) => l.role === "candidate" && l.source === "device")
    ? "Some answers were transcribed on the candidate's device and not checked by the server."
    : null;
}

export type Span = { text: string; evidence: boolean; hit: boolean };

/**
 * Case-insensitive form with the same length as the input. toLowerCase turns "İ" into two code units, which
 * would shift every offset after it and mark the wrong words, so such letters are left as they are.
 */
export const fold = (s: string) => Array.from(s, (ch) => (ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch)).join("");

/** Splits a turn at the words the AI quoted as evidence. Overlapping or touching quotes merge. */
export function evidenceSpans(text: string, quotes: string[]): Span[] {
  const lower = fold(text);
  const found: [number, number][] = [];
  for (const q of quotes) {
    const needle = fold(q.trim());
    if (!needle) continue;
    const at = lower.indexOf(needle);
    if (at >= 0) found.push([at, at + needle.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const spans: Span[] = [];
  let from = 0;
  for (const [a, b] of merged) {
    if (a > from) spans.push({ text: text.slice(from, a), evidence: false, hit: false });
    spans.push({ text: text.slice(a, b), evidence: true, hit: false });
    from = b;
  }
  if (from < text.length || spans.length === 0) spans.push({ text: text.slice(from), evidence: false, hit: false });
  return spans;
}

/** Marks search hits inside each span, so a hit inside evidence is both. */
export function searchSpans(spans: Span[], query: string): Span[] {
  const q = fold(query.trim());
  if (!q) return spans;
  const out: Span[] = [];
  for (const s of spans) {
    const lower = fold(s.text);
    let from = 0;
    for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, from)) {
      if (at > from) out.push({ ...s, text: s.text.slice(from, at), hit: false });
      out.push({ ...s, text: s.text.slice(at, at + q.length), hit: true });
      from = at + q.length;
    }
    if (from < s.text.length) out.push({ ...s, text: s.text.slice(from), hit: false });
  }
  return out;
}
