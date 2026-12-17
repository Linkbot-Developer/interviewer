import type { StageContext } from "@/lib/stages/types";

export type CandidateConfig = {
  token: string;
  agencyName: string;
  logo: string | null;
  jobTitle: string;
  /** The candidate's full time allowance, extra time included. */
  lengthMinutes: number;
  /** 100 = standard time; above 100 the candidate has extra time. */
  timeFactor: number;
  roundCount: number;
  language: string;
  languageLabel: string;
  firstName: string;
  retentionDays: number;
  retentionCapDays?: number;
  privacyContact: string | null;
  noticeVersion: string;
  processors: { name: string; receives: string; when: "always" | "voice" }[];
  caps: { ai: boolean; serverTts: boolean; serverStt: boolean; avatar: "local" | "hosted" };
  meeting?: MeetingInfo;
  stage?: StageContext;
  /** Before Join: whether the server will record the interview. After Join: what the candidate agreed to. */
  recorded?: boolean;
  calendar?: CalendarInfo;
  timing?: CandidateTiming;
};

type CandidateTiming =
  | { kind: "anytime"; expiresAt: string; calendarPath: string }
  /** `slots` are UTC ms; `picked` is the current choice. */
  | { kind: "pick"; slots: number[]; picked: string | null };

export type CalendarInfo = {
  /** ISO instant the interview starts. */
  startsAt: string;
  googleUrl: string;
  icsUrl: string;
};

export type MeetingInfo = {
  providerLabel: string;
  meetingUrl: string | null;
  meetingAt: string | null;
  noticeVersion: string;
  needsRecording: boolean;
  state: "pending" | "agreed" | "declined";
};

export type Stage =
  | { kind: "invalid" }
  | { kind: "expired" }
  | { kind: "used" }
  | { kind: "lobby" }
  | { kind: "room" }
  | { kind: "closed"; reason: string | null }
  | { kind: "withdrawn" }
  | { kind: "meeting" }
  | { kind: "stage_state"; view: "not_open_yet" | "confirming" | "closed" | "cancelled" };

export type JoinResult = { stream: MediaStream; audioContext: AudioContext };
