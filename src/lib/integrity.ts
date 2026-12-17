import type { IntegrityType } from "./db/schema";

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

type IntegritySummary = {
  tabSwitches: number;
  windowSwitches: number;
  awaySeconds: number;
  longestAwaySeconds: number;
  pastes: number;
  copies: number;
  shortcuts: number;
  typedCharacters: number;
  typedText: string;
  longSilences: number;
  cameraOff: number;
  connectionDrops: number;
  extraDisplay: boolean;
};

const secondsIn = (detail: string | null) => Number(/away for (\d+)s/.exec(detail ?? "")?.[1] ?? 0);

export const TYPED_COUNT = /^(\d{1,5}) characters? typed$/;
export const typedAmount =(n: number) => `${n} ${n === 1 ? "character" : "characters"} typed`;

function typedText(legacyText: string, counted: number): string {
  if (legacyText && counted) return `${legacyText} (and ${typedAmount(counted)})`;
  return legacyText || (counted ? typedAmount(counted) : "");
}

/**
 * Counts of the browser-observed integrity events for the recruiter's report. A typed_text detail is either
 * "<n> characters typed" or, in older rows, the typed characters themselves.
 */
export function summarizeIntegrity(events: { type: IntegrityType; detail: string | null }[]): IntegritySummary {
  let counted = 0;
  let legacyText = "";
  const s: IntegritySummary = { tabSwitches: 0, windowSwitches: 0, awaySeconds: 0, longestAwaySeconds: 0, pastes: 0, copies: 0, shortcuts: 0, typedCharacters: 0, typedText: "", longSilences: 0, cameraOff: 0, connectionDrops: 0, extraDisplay: false };
  const addAway = (detail: string | null) => {
    const seconds = secondsIn(detail);
    s.awaySeconds += seconds;
    s.longestAwaySeconds = Math.max(s.longestAwaySeconds, seconds);
  };
  for (const e of events) {
    switch (e.type) {
      case "tab_hidden":
      case "tab_blur":
        s.tabSwitches += 1;
        addAway(e.detail);
        break;
      case "window_blur":
        s.windowSwitches += 1;
        addAway(e.detail);
        break;
      case "paste":
        s.pastes += 1;
        break;
      case "copy":
        s.copies += 1;
        break;
      case "shortcut":
        s.shortcuts += 1;
        break;
      case "typed_text": {
        const count = TYPED_COUNT.exec(e.detail ?? "");
        if (count) counted += Number(count[1]);
        else legacyText += e.detail ?? "";
        break;
      }
      case "long_silence":
        s.longSilences += 1;
        break;
      case "camera_off":
        s.cameraOff += 1;
        break;
      case "connection_lost":
        s.connectionDrops += 1;
        break;
      case "extra_display":
        s.extraDisplay = true;
        break;
    }
  }
  s.typedCharacters = counted + legacyText.length;
  s.typedText = typedText(legacyText, counted);
  return s;
}
