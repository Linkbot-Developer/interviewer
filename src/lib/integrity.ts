import type { INTEGRITY_TYPES } from "./db/schema";

export type IntegrityType = (typeof INTEGRITY_TYPES)[number];

export const INTEGRITY_LABELS: Record<IntegrityType, string> = {
  tab_blur: "Left the interview tab or window",
  tab_hidden: "Switched to another tab, or minimised the window",
  window_blur: "Switched to another window or application",
  paste: "Pasted text",
  copy: "Copied or cut text from the page",
  shortcut: "Used a keyboard shortcut",
  typed_text: "Typed on the keyboard outside an answer box",
  extra_display: "More than one screen connected",
  long_silence: "Long silence",
  camera_off: "Camera turned off",
  connection_lost: "Connection dropped",
  ai_instruction: "Answer looks like instructions to the AI",
};

export type IntegritySummary = {
  tabSwitches: number;
  windowSwitches: number;
  awaySeconds: number;
  longestAwaySeconds: number;
  pastes: number;
  copies: number;
  shortcuts: number;
  typedCharacters: number;
  /** How much was typed outside an answer box, as text the page can show ("42 characters typed"). Rows from before the change hold the characters themselves. */
  typedText: string;
  longSilences: number;
  cameraOff: number;
  connectionDrops: number;
  extraDisplay: boolean;
};

const secondsIn = (detail: string | null) => Number(/away for (\d+)s/.exec(detail ?? "")?.[1] ?? 0);

// New rows store only how much was typed. Rows written before that hold the typed characters themselves.
const TYPED_COUNT = /^(\d{1,5}) characters? typed$/;
const typedAmount = (n: number) => `${n} ${n === 1 ? "character" : "characters"} typed`;

/**
 * Counts for the recruiter's report. These describe what the browser observed;
 * they are never turned into a score, a ranking or a recommendation.
 */
export function summarizeIntegrity(events: { type: IntegrityType; detail: string | null }[]): IntegritySummary {
  let counted = 0;
  let legacyText = "";
  const s: IntegritySummary = { tabSwitches: 0, windowSwitches: 0, awaySeconds: 0, longestAwaySeconds: 0, pastes: 0, copies: 0, shortcuts: 0, typedCharacters: 0, typedText: "", longSilences: 0, cameraOff: 0, connectionDrops: 0, extraDisplay: false };
  for (const e of events) {
    if (e.type === "tab_hidden" || e.type === "window_blur" || e.type === "tab_blur") {
      if (e.type === "window_blur") s.windowSwitches += 1;
      else s.tabSwitches += 1;
      const seconds = secondsIn(e.detail);
      s.awaySeconds += seconds;
      s.longestAwaySeconds = Math.max(s.longestAwaySeconds, seconds);
    } else if (e.type === "paste") s.pastes += 1;
    else if (e.type === "copy") s.copies += 1;
    else if (e.type === "shortcut") s.shortcuts += 1;
    else if (e.type === "typed_text") {
      const count = TYPED_COUNT.exec(e.detail ?? "");
      if (count) counted += Number(count[1]);
      else legacyText += e.detail ?? "";
    } else if (e.type === "long_silence") s.longSilences += 1;
    else if (e.type === "camera_off") s.cameraOff += 1;
    else if (e.type === "connection_lost") s.connectionDrops += 1;
    else if (e.type === "extra_display") s.extraDisplay = true;
  }
  s.typedCharacters = counted + legacyText.length;
  s.typedText = legacyText && counted ? `${legacyText} (and ${typedAmount(counted)})` : legacyText || (counted ? typedAmount(counted) : "");
  return s;
}
