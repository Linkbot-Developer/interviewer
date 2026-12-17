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
  /** Stage links only: the longest an application is kept, as computed by the server. */
  retentionCapDays?: number;
  privacyContact: string | null;
  noticeVersion: string;
  processors: { name: string; receives: string; when: "always" | "voice" }[];
  caps: { ai: boolean; serverTts: boolean; serverStt: boolean; avatar: "local" | "hosted" };
  /** Set for an interview a person runs on a meeting platform. */
  meeting?: MeetingInfo;
  /** Set only for an application with more than one stage. */
  stage?: StageContext;
  /** Before Join: whether the server will record the interview. After Join: what the candidate agreed to. */
  recorded?: boolean;
  /** Set when the interview has a planned time: the link offers it as a calendar event. */
  calendar?: CalendarInfo;
  /** How the recruiter set the time of an AI interview, when the candidate has something to do about it. */
  timing?: CandidateTiming;
};

export type CandidateTiming =
  /** Start whenever, before the link expires; the candidate can add a reminder at a time they choose. */
  | { kind: "anytime"; expiresAt: string; calendarPath: string }
  /** Pick a start from the offered slots (UTC ms); `picked` is the current choice, which can still change. */
  | { kind: "pick"; slots: number[]; picked: string | null };

export type CalendarInfo = {
  /** ISO instant the interview starts. */
  startsAt: string;
  /** Google Calendar's filled-in "add event" page. */
  googleUrl: string;
  /** This link's .ics file, for Apple Calendar, Outlook and other calendar apps. */
  icsUrl: string;
};

export type MeetingInfo = {
  providerLabel: string;
  meetingUrl: string | null;
  meetingAt: string | null;
  noticeVersion: string;
  /** The platform records the meeting to make the transcript. */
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
