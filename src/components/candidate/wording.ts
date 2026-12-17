/** Every sentence a candidate reads about their data, the AI, or what happens next, in the approved wording. */
import { AUDIT_INTRO } from "./notice-wording";
import type { CandidateConfig } from "./types";

export * from "./notice-wording";

export type Ctx = { agency: string; days: number | string; contact: string | null; provider?: string; recorded?: boolean };

/** The wording context of a candidate page: the agency, retention days and contact, plus any extra fields. */
export const wordingCtx = (config: Pick<CandidateConfig, "agencyName" | "retentionDays" | "privacyContact">, extra: Pick<Ctx, "provider" | "recorded"> = {}): Ctx => ({
  agency: config.agencyName,
  days: config.retentionDays,
  contact: config.privacyContact,
  ...extra,
});
/** Text with some words set in bold. `flat()` gives the plain sentence. */
export type Rich = ReadonlyArray<string | { strong: string }>;

export const flat = (value: Rich | string): string => (typeof value === "string" ? value : value.map((part) => (typeof part === "string" ? part : part.strong)).join(""));

const contactOrRecruiter = (ctx: Ctx) => ctx.contact ?? `the recruiter at ${ctx.agency}`;
const providerOf = (ctx: Ctx) => ctx.provider ?? "the meeting platform";
const contactAgencyOrRecruiter = (ctx: Ctx): Rich => (ctx.contact ? [`${ctx.agency}: `, { strong: ctx.contact }, "."] : [`the recruiter at ${ctx.agency}.`]);
const mediaKept = (ctx: Ctx) => (ctx.recorded ? "We delete the recording of your interview at the same time." : "We did not save any video or audio.");
const recruiterDecides = (ctx: Ctx) => `A recruiter at ${ctx.agency} reads the transcript and decides the next step. The AI does not make that decision.`;
const STILL_CONSIDERED = "If you still want to be considered for the role, contact the recruiter. You can close this window now.";

export const RECORDING_ON = "Recording";

/** The closing page's note while the last part of the recording uploads; null once it is saved. */
export const recordingSave = (state: "off" | "recording" | "saving" | "saved" | "unsaved", pending: number): string | null =>
  state === "saving" || (state === "recording" && pending > 0)
    ? "Saving the last part of the recording. Please keep this page open for a moment."
    : state === "unsaved"
      ? "Part of the recording could not be saved. Your answers and the transcript are saved."
      : null;

export const END_DIALOG = "If you end now, the recruiter gets the answers you gave so far. If you want your answers deleted instead, choose “Stop and delete my data”.";
export const WITHDRAW_QUESTION = "Delete your answers, the transcript and your personal details? This cannot be undone.";
export const WITHDRAW_CONSEQUENCE = "We keep only a short audit record, without your name or your answers.";
export const REJOIN = "Rejoin to continue from the last question. The answers you already sent are saved.";
export const PAUSED =
  "The interview is paused. If your connection comes back within 2 minutes, it continues on its own. The answers you already sent are saved. An answer you were still giving or typing may not be.";

export const CLOSING: Record<string, string> = {
  completed: "You reached the end of the interview.",
  candidate_ended: "You ended the interview. The recruiter gets the answers you gave before you ended it.",
  time_limit: "The interview reached its time limit and was closed. The answers you sent were saved.",
  connection_lost:
    "Your connection was lost for more than 2 minutes, so the interview was closed. The answers you sent before then were saved. If you want to continue, ask the recruiter for a new link.",
};

export const nextSteps = (ctx: Ctx) => `${recruiterDecides(ctx)} If there is a next step, the recruiter will contact you.`;

export const retentionAndRights = (ctx: Ctx): Rich => [
  `We delete your transcript and the notes made from it ${ctx.days} days after your interview. ${mediaKept(ctx)} For a copy of your data, a correction, or an interview with a person instead, contact `,
  ...contactAgencyOrRecruiter(ctx),
];

export const WITHDRAWN_TITLE = "Your data has been deleted";
export const withdrawnAi = (ctx: Ctx): string[] => [
  "Your answers, the transcript and your personal details were deleted. No assessment will be made from this interview.",
  `${ctx.agency} keeps a short audit record. It does not have your name or your answers. It shows that an invite for you existed, and when; what was done with it, and when, including that you chose to delete your data; and the recruiter's decision, if there was one.`,
  STILL_CONSIDERED,
];
export const withdrawnMeeting = (ctx: Ctx): string[] => [
  `The transcript, the notes and your personal details held in this tool were deleted. No notes will be made from this transcript. This does not delete anything ${providerOf(ctx)} holds in ${ctx.agency}'s account. To ask about that, contact ${contactOrRecruiter(ctx)}.`,
  `${ctx.agency} keeps a short audit record. It does not have your name or your transcript. It shows that an invite for you existed, and when; what was done with it, and when, including that you agreed and then withdrew; and the recruiter's decision, if there was one.`,
  "You can close this window now.",
];

export const LINK = {
  invalid: { title: "This link is not valid", text: "Check that you copied the whole link, or ask the recruiter to send it again." },
  expired: { title: "This link has expired", text: (ctx: Ctx) => `Interview links stop working after a set time. Ask the recruiter at ${ctx.agency} for a new one.` },
  used: {
    title: "This link has already been used",
    text: (ctx: Ctx) => `If that was you and you were disconnected for less than 2 minutes, open it again in the same browser. Otherwise ask the recruiter at ${ctx.agency} for a new link.`,
  },
} as const;

export const terminalContact = (ctx: Ctx): Rich =>
  ctx.contact ? [`Contact ${ctx.agency}: `, { strong: ctx.contact }] : [`Contact the recruiter at ${ctx.agency} who sent you this link.`];

export const MEETING_HEADING = "What happens to the transcript if you agree";

/** The meeting consent bullets. `stages` uses the multi-stage retention bullet; empty `processorNames` omits the recipients bullet. */
export const meetingPoints = (ctx: Ctx, needsRecording: boolean, processorNames: readonly string[], stages = false): Rich[] => {
  const provider = providerOf(ctx);
  const storage = needsRecording
    ? `This interview tool does not store audio or video. ${provider} may record the meeting to make the transcript. If it does, the recruiter will tell you at the start of the meeting. Any recording, and ${provider}'s own copy of the transcript, stay in ${ctx.agency}'s ${provider} account, under that account's settings.`
    : `This interview tool does not store audio or video. ${provider} shows everyone in the meeting when transcription is on. ${provider} also keeps its own copy of the transcript in ${ctx.agency}'s ${provider} account, under that account's settings.`;
  const retention = stages
    ? `This tool deletes the transcript and the notes ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application. It keeps a short audit record without your name or the transcript: what was done and when, and the recruiter's decisions, if there are any. This does not delete anything ${provider} holds in ${ctx.agency}'s account.`
    : `This tool deletes the transcript and the notes ${ctx.days} days after the import. It keeps a short audit record without your name or the transcript: what was done and when, and the recruiter's decision, if there is one. This does not delete anything ${provider} holds in ${ctx.agency}'s account.`;
  const points: Rich[] = [
    ["If you agree, the recruiter imports the ", { strong: "text transcript" }, ` that ${provider} makes of the conversation after the meeting.`],
    [
      "An AI model reads the text of the conversation, including the interviewer's questions. It prepares notes against the job's criteria, based only on what you said, and quotes your words. It does not see or hear you. Nothing about your face, voice, accent or appearance is used.",
    ],
    [`A person at ${ctx.agency} reads the transcript and makes every decision. The AI does not decide.`],
    [storage],
    [retention],
  ];
  if (processorNames.length > 0) {
    points.push([`Services that handle your data for this interview: ${processorNames.join("; ")}. They work for ${ctx.agency} and may be outside your country.`]);
  }
  points.push([`You can ask ${ctx.agency} for a copy of your data, a correction or earlier deletion.`]);
  return points;
};

export const meetingDecline = (ctx: Ctx): Rich => [
  "If you decline, your interview still goes ahead. The recruiter assesses it without these notes. Questions or data requests: ",
  { strong: contactOrRecruiter(ctx) },
  ".",
];

export const MEETING_WITHDRAW_EFFECT = "If the transcript was already imported, changing your mind deletes the transcript and notes held in this tool.";
export const STAGE_MEETING_WITHDRAW_EFFECT =
  "If you change your mind, this stage ends. If the transcript was already imported, we delete the transcript and notes from this stage. To delete your data from every stage, use “Stop and delete my data”.";

export const meetingStatus = (ctx: Ctx, stages = false) => ({
  pending: "You have not chosen yet.",
  agreed: `You agreed. You can change your mind on this page until the link expires. After that, contact ${contactOrRecruiter(ctx)}. ${stages ? STAGE_MEETING_WITHDRAW_EFFECT : MEETING_WITHDRAW_EFFECT}`,
  declined: "You declined. No transcript will be imported. You can still agree here if you change your mind.",
});

export const ERROR_CANDIDATE =
  "This is a problem on our side. It is not your fault. Try again in a moment. If it keeps happening, contact the recruiter and give them the reference below.";

export const stageHeading = (n: number, m: number, title: string) => `This is stage ${n} of ${m}: ${title}`;

/** What follows the stage: `none` for the final stage, `next_planned` for a scheduled job, `contact_if_next` for a gated job. */
export type StageNextKind = "none" | "contact_if_next" | "next_planned";

export const stageBlockLines = (m: number, next: StageNextKind): string[] => [
  `This application has ${m} stages. Each stage is a separate session, and you are asked for your consent at each one.`,
  next === "next_planned"
    ? "Later stages are planned for the dates you were given. A stage goes ahead only if a person at the agency, not the AI, decides that you move on to it."
    : next === "contact_if_next"
      ? "A person at the agency, not the AI, decides whether you are invited to the next stage."
      : "A person at the agency, not the AI, decides what happens after this stage.",
  "Your answers may be read by the people who interview you in other stages.",
  "An AI interviewer in a stage after the first may be told which topics earlier stages already covered, so it does not repeat them. It is not told your scores or what you said.",
  "If you stop and delete your data at any stage, we delete your data from every stage, and your application in this tool ends.",
];

export const stageConsentLabel = (ctx: Ctx) =>
  `I understand that an AI will interview me in this stage. I agree that my answers in this stage are turned into text, summarised and assessed by AI against this role's criteria, and shared with ${ctx.agency}, including the people who interview me in other stages, as described above.`;

const stageCapInAnyCase = (capDays?: number) => (capDays === undefined ? "" : ` In any case, we delete them no later than ${capDays} days after your application was created.`);
const stagePlannedNotBefore = (capDays?: number) =>
  capDays === undefined
    ? "We do not delete them before a stage that is planned or open has taken place."
    : `We do not delete them before a stage that is planned or open has taken place, unless the ${capDays} days have passed.`;

export const stageKeptFor = (ctx: Ctx & { capDays?: number }) => ({
  lead: `We delete the transcripts, summaries, session signals and your personal details ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application.${stageCapInAnyCase(ctx.capDays)} ${stagePlannedNotBefore(ctx.capDays)} If you are invited to another stage, the ${ctx.days} days start again when that stage ends.`,
  intro: AUDIT_INTRO,
  items: [
    "that an invite for this job existed, when it was created and when its link expires, the stage sessions that were created and the status of each, and the type of each interview (AI or with a person)",
    "the recruiter's decisions and cancellations at each stage, when they were made, and who made them",
    "a log of what was done and when, for example that a stage started, that you made a request, or that your data was deleted and why",
  ],
});
export const stageInShortKept = (ctx: Ctx) =>
  `We delete the transcripts, summaries, session signals and your personal details ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application. You can stop and delete your data at any time, and that deletes it from every stage. “How long it is kept” says what we keep afterwards.`;
export const STAGE_CHOICE_STOP =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the transcripts and your personal details from every stage. We keep only the audit record described under “How long it is kept”.";

export const stageRetentionAndRights = (ctx: Ctx & { capDays?: number }): Rich => [
  `We delete your transcripts and the notes made from them ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application.${stageCapInAnyCase(ctx.capDays)} If you are invited to another stage, the ${ctx.days} days start again when that stage ends. ${mediaKept(ctx)} For a copy of your data, a correction, or an interview with a person instead, contact `,
  ...contactAgencyOrRecruiter(ctx),
];

export const stageFinished = (n: number, m: number) => `Stage ${n} of ${m} is finished`;
export const nextStepsScheduled = (ctx: Ctx, nextN: number, m: number, title: string | undefined, when: string): string[] => [
  recruiterDecides(ctx),
  `Your next session, stage ${nextN} of ${m}${title ? `: ${title}` : ""}, is booked for ${when}, your time. It goes ahead only if the recruiter decides that you move on to it. If it does, you are asked for your consent again when it starts. If it does not go ahead, the link for it stops working.`,
];

export const STAGE_CANCELLED = {
  title: "This link is no longer active",
  text: "This link does not work any more. If the recruiter sent you a new link or a new time, use that one. If you have questions, contact the recruiter.",
} as const;
export const STAGE_NOT_OPEN_TITLE = "This interview is not open yet";
export const STAGE_NOT_OPEN_TAIL = "Come back to this link then. There is nothing to do before that.";
export const STAGE_CONFIRMING_TITLE = "Your next step is being confirmed";
export const stageConfirmingText = (ctx: Ctx) => `The time for this stage has started, but ${ctx.agency} has not confirmed it yet. Please check this link again in a little while.`;
export const STAGE_CLOSED_TITLE = "The time for this interview has passed";
export const STAGE_CLOSED_TAIL = "To arrange a new time, contact the recruiter.";

export const STAGE_WITHDRAW_QUESTION = "Delete your answers, the transcripts and your personal details from every stage of this application, including stages that have not taken place yet?";
export const STAGE_WITHDRAW_CONSEQUENCE = "Your application in this tool ends, and your links stop working. This cannot be undone. We keep only a short audit record, without your name or your answers.";
export const withdrawnStages = (ctx: Ctx, meetingPlatforms = 0): string[] => [
  `Your answers, the transcripts and your personal details were deleted from every stage of this application. No assessment will be made from your interviews, and your links no longer work.${meetingPlatforms > 0 ? ` ${stageMeetingPlatformLine(ctx, meetingPlatforms)}` : ""}`,
  `${ctx.agency} keeps a short audit record. It does not have your name or your answers. It shows that an invite for you existed and when it was created; which stage sessions were created and the status of each; what was done with it, and when, including that you chose to delete your data; and the recruiter's decisions and cancellations, if there were any, with their dates and who made them.`,
  STILL_CONSIDERED,
];

export const stageMeetingWithdrawn = (ctx: Ctx) =>
  `You withdrew your agreement. This stage has ended. No transcript from it will be used, and any transcript or notes already held in this tool were deleted. This does not delete your data from other stages, or anything ${providerOf(ctx)} holds in ${ctx.agency}'s account. To delete your data from every stage, use “Stop and delete my data”. To take part in this stage after all, contact ${contactOrRecruiter(ctx)}.`;

export const stageMeetingPlatformLine = (ctx: Ctx, platforms = 1) =>
  platforms > 1 ? `This does not delete anything the meeting platforms hold in ${ctx.agency}'s account.` : `This does not delete anything the meeting platform holds in ${ctx.agency}'s account.`;

export const STAGE_MEETING_CHOICE =
  "You can withdraw your agreement to the transcript on this page. That ends this stage and deletes its transcript and notes. It does not delete your other stages.";

export const STAGE_NOT_READY = {
  title: "This interview cannot start just now",
  text: "Something is not ready on our side. It is not your fault. Please try this link again in a little while.",
} as const;
