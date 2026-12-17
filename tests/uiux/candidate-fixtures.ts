import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CandidateFlow } from "@/components/candidate/flow";
import { Lobby } from "@/components/candidate/lobby";
import { MeetingRoom } from "@/components/candidate/room";
import type { CandidateConfig, JoinResult, Stage } from "@/components/candidate/types";
import type * as W from "@/components/candidate/wording";
import type { StageContext } from "@/lib/stages/types";
import fixture from "./candidate-wording.fixture.json";

export const approved = fixture as Record<string, string>;

export const PLACEHOLDERS: W.Ctx = { agency: "{agency}", days: "{N}", contact: "{contact}", provider: "{Provider}" };

/** Replaces each `{key}` placeholder in `text` with its value. */
export const fill = (text: string, values: Record<string, string>) => Object.entries(values).reduce((out, [k, v]) => out.split(`{${k}}`).join(v), text);

export const candidateConfig: CandidateConfig = {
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

export const noticeConfig: CandidateConfig = {
  ...candidateConfig,
  privacyContact: "privacy@harbourfinch.example",
  processors: [{ name: "Vercel (hosting)", receives: "everything you send to this site", when: "always" }],
};

export const noticeCtx: W.Ctx = { agency: noticeConfig.agencyName, days: 30, contact: noticeConfig.privacyContact };

export const NOTICE_BLOCKS = "li|p|h[1-6]|summary|div|label|section|ul|button";

/** The visible text of static markup: tags dropped, a space after each closing tag named in `closingTags`, entities decoded, whitespace squashed. */
export const plainText = (html: string, closingTags?: string) => {
  const spaced = closingTags ? html.replace(new RegExp(`</(${closingTags})>`, "g"), "$& ") : html;
  return squash(spaced.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
};

export const squash = (s: string) => s.replace(/\s+/g, " ");

export const words = (html: string) => plainText(html, `${NOTICE_BLOCKS}|span`);

export const lobbyHtml = (config: CandidateConfig) => renderToStaticMarkup(h(Lobby, { config, onJoined: () => {}, onUnavailable: () => {} }));

export const flowHtml = (config: CandidateConfig, initialStage: Stage) => renderToStaticMarkup(h(CandidateFlow, { config, initialStage }));

export const flow = (config: CandidateConfig, stage: Stage) => words(flowHtml(config, stage));

const track = {} as MediaStreamTrack;
const stream = { getAudioTracks: () => [track], getVideoTracks: () => [track], getTracks: () => [track, track] } as unknown as MediaStream;

export const joined: JoinResult = { stream, audioContext: {} as AudioContext };

export const renderRoom = (join: JoinResult | null) => renderToStaticMarkup(h(MeetingRoom, { config: candidateConfig, join, brand: null, onEnded: () => {} }));

export const STAGE_VERSION = "test-version#stages.1";
export const plannedStart = Date.UTC(2026, 11, 18, 7, 0);

export const stageOf = (over: Partial<StageContext> = {}): StageContext => ({
  stageN: 2,
  stageM: 3,
  title: "Deep dive",
  windowStart: plannedStart - 10 * 60_000,
  windowEnd: plannedStart + 60 * 60_000,
  plannedStart,
  lengthMin: 35,
  agencyTz: "Asia/Jakarta",
  view: "open",
  nextStepKind: "contact_if_next",
  ...over,
});

export const stageConfig = (over: Partial<StageContext> = {}): CandidateConfig => ({ ...noticeConfig, noticeVersion: STAGE_VERSION, retentionCapDays: 180, stage: stageOf(over) });
