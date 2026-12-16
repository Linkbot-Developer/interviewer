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
  /** False for almost everyone: the interview is voice only unless the recruiter allowed typing for this candidate. */
  allowText: boolean;
  roundCount: number;
  language: string;
  languageLabel: string;
  firstName: string;
  retentionDays: number;
  /** Stage links only: the longest an application is kept, from the server's `stagesMaxRetentionDays(retentionDays)` (approved R16.6). Never computed in the browser. */
  retentionCapDays?: number;
  /** Where the candidate sends data requests; null when the agency has not set one. */
  privacyContact: string | null;
  /** The NOTICE_VERSION the server rendered this page with. The lobby sends it back so a notice that changed meanwhile is refused (409). */
  noticeVersion: string;
  /** Third parties that receive data in this deployment, shown before consent. */
  processors: { name: string; receives: string; when: "always" | "voice" }[];
  caps: { ai: boolean; serverTts: boolean; serverStt: boolean; avatar: "local" | "hosted" };
  /** Set for an interview a person runs on a meeting platform; the link then only records transcript consent. */
  meeting?: MeetingInfo;
  /** Set only for an application with more than one stage (loadStageContext). Undefined for combined and single-stage links: those render exactly as before. */
  stage?: StageInfo;
  /**
   * This AI interview is recorded (camera, the candidate's voice, the interviewer's voice). Before Join it follows the job's
   * setting; after Join it is what the candidate agreed to (candidates.recording). The notice and the room both read it.
   */
  recorded?: boolean;
};

/**
 * What a stage link needs from the server (StageContext). Without `plannedStart` the page shows the time the link opens; without
 * `lengthMin` it names no length; without `nextStageTitle` the scheduled closing names the stage by number only.
 */
export type StageInfo = StageContext;

export type MeetingInfo = {
  providerLabel: string;
  /** The meeting link, when the recruiter gave one. */
  meetingUrl: string | null;
  /** ISO time of the meeting, when known. */
  meetingAt: string | null;
  noticeVersion: string;
  /** Platforms that would record before a transcript exists (Lark, Zoom recording transcripts). */
  needsRecording: boolean;
  state: "pending" | "agreed" | "declined";
};

export type Stage =
  | { kind: "invalid" }
  | { kind: "expired" }
  | { kind: "used" }
  | { kind: "lobby" }
  | { kind: "room"; mode: "voice" | "text" }
  | { kind: "closed"; reason: string | null }
  | { kind: "withdrawn" }
  | { kind: "meeting" }
  /** A stage link that cannot run yet or any more: not open yet, being confirmed, time passed, or no longer active (spec 2.10). */
  | { kind: "stage_state"; view: "not_open_yet" | "confirming" | "closed" | "cancelled" };

export type JoinResult = { mode: "voice" | "text"; stream: MediaStream | null; audioContext: AudioContext | null };
