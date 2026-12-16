/**
 * Every sentence a candidate reads that carries a statement about their data, the AI, or what happens next.
 * The words are copied from .mission/uiux/artifacts/legal/approved-wording.md (rev 4, owner decisions D-1 to D-3)
 * and are tested against a fixture of that file (tests/uiux/candidate-wording.test.ts). Presentation is free,
 * the words are not: change a sentence here only with a new approved-wording revision and a version bump.
 *
 * Placeholders: `agency`, `days` (retention), `contact` (the agency's privacy contact, or null), `provider`
 * (meeting platform label). No JSX in this file, so the test runs it as plain data.
 */

/** `recorded`: the AI interview is recorded (the job's setting). Unset or false gives exactly the approved text. */
export type Ctx = { agency: string; days: number | string; contact: string | null; provider?: string; recorded?: boolean };
/** Text with some words set in bold. `flat()` gives the plain sentence. */
export type Rich = ReadonlyArray<string | { strong: string }>;

export const flat = (value: Rich | string): string => (typeof value === "string" ? value : value.map((part) => (typeof part === "string" ? part : part.strong)).join(""));

/** `{contact}` in the approved text: the privacy contact when set, otherwise the recruiter at the agency. */
export const contactOrRecruiter = (ctx: Ctx) => ctx.contact ?? `the recruiter at ${ctx.agency}`;

// ---- A. Candidate notice, step 1 (NOTICE_VERSION) ----

export const AI_HEADING = "Your interviewer is an AI";
export const AI_INTRO =
  "You will talk with Anna. Anna is an AI interviewer, shown as an animated person. Anna is software, not a human. Anna asks the questions and may ask more questions about your answers. Anna does not decide whether you go on to the next step.";

export const CAPTURED: ReadonlyArray<{ lead: string; text: string }> = [
  { lead: "Audio:", text: "a speech service (listed below) turns your voice into text while you talk. We do not save the audio." },
  { lead: "Camera:", text: "we only note whether your camera is on or off. Your video is shown only to you. It is not sent anywhere, recorded or analysed." },
  { lead: "Transcript:", text: "the text of what you and the interviewer say, with timestamps." },
];

// ---- A-rec. A recorded interview (notice variant '#rec.1') ----
// Approved by legal on 2026-12-16 (COMPLIANCE.md, "Interview recording"). Shown only when a job records and
// RECORDING_APPROVED_AT is set. Each item replaces the matching sentence of the approved text: a change in meaning needs a
// new legal review and a bump of the '#rec' revision.

export const RECORDING_ON = "Recording";

export const CAPTURED_RECORDED: ReadonlyArray<{ lead: string; text: string }> = [
  { lead: "Recording:", text: "this interview is recorded: your camera video, your voice and the interviewer's voice. A speech service (listed below) also turns your voice into text while you talk." },
  { lead: "Camera:", text: "the recording includes your camera video. No one analyses it: it is not used to score you or to detect emotions, and no face recognition is done." },
  { lead: "Transcript:", text: "the text of what you and the interviewer say, with timestamps." },
];

export const captured = (recorded?: boolean) => (recorded ? CAPTURED_RECORDED : CAPTURED);

/** The closing page, while the last part of the recording uploads. Nothing once it is saved. */
export const recordingSave = (state: "off" | "recording" | "saving" | "saved" | "unsaved", pending: number): string | null =>
  state === "saving" || (state === "recording" && pending > 0)
    ? "Saving the last part of the recording. Please keep this page open for a moment."
    : state === "unsaved"
      ? "Part of the recording could not be saved. Your answers and the transcript are saved."
      : null;

export const IN_SHORT_MEDIA = "A speech service turns your voice into text while you talk. We do not save your video or audio.";
export const IN_SHORT_MEDIA_RECORDED =
  "This interview is recorded: your camera video and both voices. The recruiter can watch it beside the transcript. A speech service turns your voice into text while you talk.";

const RECORDING_SEEN = " They can also watch the recording of the interview. No one uses the video to score you.";
const RECORDING_KEPT = "We delete the recording of your interview at the same time.";
const NOT_SAVED = "We did not save any video or audio.";
const mediaKept = (ctx: Ctx) => (ctx.recorded ? RECORDING_KEPT : NOT_SAVED);

export const SIGNALS = {
  lead: "Session signals.",
  text: "We note each of these, with the time it happened:",
  items: [
    "when you leave this tab or window, and for how long. We cannot see where you go, or your other tabs, windows or apps",
    "what you type on this page outside an answer box. The recruiter can read what you type",
    "copying and pasting",
    "keyboard shortcuts",
    "whether more than one screen is connected",
    "long silences",
    "when your camera is off",
    "lost connections",
    "answers that look like instructions to the AI",
  ],
  close: "The recruiter reads these notes and decides what they mean. They do not change any score.",
} as const;

export const NOT_SCORED = {
  items: [
    "Your face, appearance or surroundings.",
    "Your accent, voice, age, gender or any other personal characteristic.",
    "Emotions or facial expressions. These are not measured at all.",
    "Speaking speed and filler words. The recruiter can see these counts. They are marked as not for comparing candidates. They are not part of the assessment.",
  ],
  close: "The assessment looks only at the content of your answers, against criteria set for this role.",
} as const;

export const whoSeesResult = (ctx: Ctx) =>
  `Recruiters at ${ctx.agency} see the result. They may share it with the employer they are hiring for. They get the transcript and an AI-prepared summary with quotes from your answers.${ctx.recorded ? RECORDING_SEEN : ""} Only a person can record a decision. The AI cannot.`;

export const keptFor = (ctx: Ctx) => ({
  lead: `We delete the ${ctx.recorded ? "recording, " : ""}transcript, summary, session signals and your personal details ${ctx.days} days after your interview.`,
  intro: "For audit, we keep a short record. It does not have your name or your answers. It shows:",
  items: [
    "that an invite for this job existed, when it was made and how far it got, and the type of interview (AI or with a person)",
    "the recruiter's decision, if there is one, and who made it",
    "a log of what was done and when, for example that the interview started, that you made a request, or that your data was deleted and why",
  ],
});

export const processorsIntro = (ctx: Ctx) => `These services work on behalf of ${ctx.agency}. They may be located outside your country.`;
export const processorsNone = (ctx: Ctx) => `None in this demonstration: the interviewer is scripted and runs on ${ctx.agency}'s own server.`;
export const NOT_USED_IF_TYPING = "Not used if you type your answers.";

export const CHOICE_VOICE =
  "The interview is spoken. You answer out loud, as in a video call. If you cannot answer by speaking, ask for a different way to answer before you start (contact details below).";
export const CHOICE_TYPING = "The recruiter has arranged for you to type your answers if you prefer. You choose on the next step.";
export const CHOICE_STOP =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the transcript and your personal details. We keep only the audit record described under “How long it is kept”.";
export const CHOICE_STOP_RECORDED =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the recording, the transcript and your personal details. We keep only the audit record described under “How long it is kept”.";
export const choiceStop = (recorded?: boolean) => (recorded ? CHOICE_STOP_RECORDED : CHOICE_STOP);

/** The rights bullet. The contact is bold; with none set the approved fallback sentence ends it. */
export const choiceRights = (ctx: Ctx): Rich => [
  "You can ask for a copy of your data, a correction or earlier deletion at any time. For extra time, other changes that help you take part, or an interview with a person instead of the AI, ask before you start, because these are set on your link. ",
  ...(ctx.contact ? [`Contact ${ctx.agency}: `, { strong: ctx.contact }, "."] : [`Contact the recruiter at ${ctx.agency} who sent you this link.`]),
];

export const consentLabel = (ctx: Ctx) =>
  `I understand that an AI will interview me. I agree that my answers are turned into text, summarised and assessed by AI against this role's criteria, and shared with ${ctx.agency}, as described above.`;

/** The cue under "In short" that restates the stop bullet (approved-wording O, csv line 8). */
export const STOP_CUE = "You can stop and delete your data at any time. “How long it is kept” says what we keep afterwards.";

// ---- B. Device check ----

export const JOIN_ONCE =
  "When you join, the interview starts and your link is used. If your connection drops, open the link again in this same browser within 2 minutes. After that, the interview is closed and you need a new link from the recruiter.";

// ---- C. Room ----

export const END_DIALOG = "If you end now, the recruiter gets the answers you gave so far. If you want your answers deleted instead, choose “Stop and delete my data”.";
/** C2, split in two so the confirmation can show the consequence in its own slot. Joined with a space it is the approved sentence. */
export const WITHDRAW_QUESTION = "Delete your answers, the transcript and your personal details? This cannot be undone.";
export const WITHDRAW_CONSEQUENCE = "We keep only a short audit record, without your name or your answers.";
export const NO_SPEECH_RECOGNITION = {
  typingNotAllowed:
    "This browser cannot turn your speech into text. Open this link in Chrome, Edge or Safari. If that does not work, ask the recruiter for a different way to answer.",
  typingAllowed: "This browser cannot turn your speech into text, so please type your answers.",
} as const;
export const REJOIN = "Rejoin to continue from the last question. The answers you already sent are saved.";
export const PAUSED =
  "The interview is paused. If your connection comes back within 2 minutes, it continues on its own. The answers you already sent are saved. An answer you were still giving or typing may not be.";

// ---- D. Closing page ----

export const CLOSING: Record<string, string> = {
  completed: "You reached the end of the interview.",
  candidate_ended: "You ended the interview. The recruiter gets the answers you gave before you ended it.",
  time_limit: "The interview reached its time limit and was closed. The answers you sent were saved.",
  connection_lost:
    "Your connection was lost for more than 2 minutes, so the interview was closed. The answers you sent before then were saved. If you want to continue, ask the recruiter for a new link.",
};

export const nextSteps = (ctx: Ctx) =>
  `A recruiter at ${ctx.agency} reads the transcript and decides the next step. The AI does not make that decision. If there is a next step, the recruiter will contact you.`;

export const retentionAndRights = (ctx: Ctx): Rich => [
  `We delete your transcript and the notes made from it ${ctx.days} days after your interview. ${mediaKept(ctx)} For a copy of your data, a correction, or an interview with a person instead, contact `,
  ...(ctx.contact ? [`${ctx.agency}: `, { strong: ctx.contact }, "."] : [`the recruiter at ${ctx.agency}.`]),
];

// ---- E. Withdrawn pages ----

export const WITHDRAWN_TITLE = "Your data has been deleted";
export const withdrawnAi = (ctx: Ctx): string[] => [
  "Your answers, the transcript and your personal details were deleted. No assessment will be made from this interview.",
  `${ctx.agency} keeps a short audit record. It does not have your name or your answers. It shows that an invite for you existed, and when; what was done with it, and when, including that you chose to delete your data; and the recruiter's decision, if there was one.`,
  "If you still want to be considered for the role, contact the recruiter. You can close this window now.",
];
export const withdrawnMeeting = (ctx: Ctx): string[] => [
  `The transcript, the notes and your personal details held in this tool were deleted. No notes will be made from this transcript. This does not delete anything ${ctx.provider ?? "the meeting platform"} holds in ${ctx.agency}'s account. To ask about that, contact ${contactOrRecruiter(ctx)}.`,
  `${ctx.agency} keeps a short audit record. It does not have your name or your transcript. It shows that an invite for you existed, and when; what was done with it, and when, including that you agreed and then withdrew; and the recruiter's decision, if there was one.`,
  "You can close this window now.",
];

// ---- F. Link states ----

export const LINK = {
  invalid: { title: "This link is not valid", text: "Check that you copied the whole link, or ask the recruiter to send it again." },
  expired: { title: "This link has expired", text: (ctx: Ctx) => `Interview links stop working after a set time. Ask the recruiter at ${ctx.agency} for a new one.` },
  used: {
    title: "This link has already been used",
    text: (ctx: Ctx) => `If that was you and you were disconnected for less than 2 minutes, open it again in the same browser. Otherwise ask the recruiter at ${ctx.agency} for a new link.`,
  },
} as const;

/** The closing line on every terminal page: the contact when the agency set one, else the approved fallback. */
export const terminalContact = (ctx: Ctx): Rich =>
  ctx.contact ? [`Contact ${ctx.agency}: `, { strong: ctx.contact }] : [`Contact the recruiter at ${ctx.agency} who sent you this link.`];

// ---- G. Meeting consent page (MEETING_NOTICE_VERSION) ----

export const MEETING_HEADING = "What happens to the transcript if you agree";

/** The seven bullets, in the approved order. `processorNames` empty omits the recipients bullet (G2.6). */
export const meetingPoints = (ctx: Ctx, needsRecording: boolean, processorNames: readonly string[], stages = false): Rich[] => {
  const provider = ctx.provider ?? "the meeting platform";
  const storage = needsRecording
    ? `This interview tool does not store audio or video. ${provider} may record the meeting to make the transcript. If it does, the recruiter will tell you at the start of the meeting. Any recording, and ${provider}'s own copy of the transcript, stay in ${ctx.agency}'s ${provider} account, under that account's settings.`
    : `This interview tool does not store audio or video. ${provider} shows everyone in the meeting when transcription is on. ${provider} also keeps its own copy of the transcript in ${ctx.agency}'s ${provider} account, under that account's settings.`;
  const points: Rich[] = [
    ["If you agree, the recruiter imports the ", { strong: "text transcript" }, ` that ${provider} makes of the conversation after the meeting.`],
    [
      "An AI model reads the text of the conversation, including the interviewer's questions. It prepares notes against the job's criteria, based only on what you said, and quotes your words. It does not see or hear you. Nothing about your face, voice, accent or appearance is used.",
    ],
    [`A person at ${ctx.agency} reads the transcript and makes every decision. The AI does not decide.`],
    [storage],
    [
      // The multi-stage page swaps this one bullet for the approved R8 variant (G2.5); the other six are unchanged.
      stages
        ? stageMeetingRetention(ctx)
        : `This tool deletes the transcript and the notes ${ctx.days} days after the import. It keeps a short audit record without your name or the transcript: what was done and when, and the recruiter's decision, if there is one. This does not delete anything ${provider} holds in ${ctx.agency}'s account.`,
    ],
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

export const meetingStatus = (ctx: Ctx, stages = false) => ({
  pending: "You have not chosen yet.",
  agreed: stages
    ? stageMeetingAgreed(ctx)
    : `You agreed. You can change your mind on this page until the link expires. After that, contact ${contactOrRecruiter(ctx)}. If the transcript was already imported, changing your mind deletes the transcript and notes held in this tool.`,
  declined: "You declined. No transcript will be imported. You can still agree here if you change your mind.",
});
/** The last sentence of the "agreed" status, reused on an expired link where the only thing left is to withdraw. */
export const MEETING_WITHDRAW_EFFECT = "If the transcript was already imported, changing your mind deletes the transcript and notes held in this tool.";

// ---- H. Error page ----

export const ERROR_CANDIDATE =
  "This is a problem on our side. It is not your fault. Try again in a moment. If it keeps happening, contact the recruiter and give them the reference below.";

// ---- R. Multi-stage interviews (approved-wording.md section R, rev 6) ----
// Used only for an application with more than one stage. A single-stage or combined link never reads anything below.

/**
 * L4 of the stage block has two sentences (approved-wording R1, rev 6.1). The first says what a later-stage AI may be told and may ship now,
 * while the code passes no more than topic or question ids and recruiter-written topics. The second ("not told your scores or what you said")
 * is a product promise. It went on when t77's continuity canary test was green (director's go); STAGES_NOTICE_REV bumps in the same release.
 */
export const L4_FIRST = true;
export const L4_SECOND = true;
const L4_FIRST_TEXT = "An AI interviewer in a stage after the first may be told which topics earlier stages already covered, so it does not repeat them.";
const L4_SECOND_TEXT = "It is not told your scores or what you said.";

export const stageHeading = (n: number, m: number, title: string) => `This is stage ${n} of ${m}: ${title}`;

/** What follows the stage: `none` is the final stage, `next_planned` a scheduled job, `contact_if_next` a gated job (spec 2.9, R1 L2). */
export type StageNextKind = "none" | "contact_if_next" | "next_planned";

/** R1: the stage block's lines, in order. L2 depends on the mode and position; L4 only when enabled. */
export const stageBlockLines = (m: number, next: StageNextKind): string[] => [
  `This application has ${m} stages. Each stage is a separate session, and you are asked for your consent at each one.`,
  next === "next_planned"
    ? "Later stages are planned for the dates you were given. A stage goes ahead only if a person at the agency, not the AI, decides that you move on to it."
    : next === "contact_if_next"
      ? "A person at the agency, not the AI, decides whether you are invited to the next stage."
      : "A person at the agency, not the AI, decides what happens after this stage.",
  "Your answers may be read by the people who interview you in other stages.",
  ...(L4_FIRST ? [L4_SECOND ? `${L4_FIRST_TEXT} ${L4_SECOND_TEXT}` : L4_FIRST_TEXT] : []),
  "If you stop and delete your data at any stage, we delete your data from every stage, and your application in this tool ends.",
];

/** R2: the consent line for an AI session of a multi-stage application. */
export const stageConsentLabel = (ctx: Ctx) =>
  `I understand that an AI will interview me in this stage. I agree that my answers in this stage are turned into text, summarised and assessed by AI against this role's criteria, and shared with ${ctx.agency}, including the people who interview me in other stages, as described above.`;

/** R3: "How long it is kept" (replaces both A8 blocks) and In short fact 5. */
/**
 * The retention cap (approved R16.6, decision A by t78/t77): a multi-stage application is deleted no later than {cap} days after it was
 * created, and the "not before a planned or open stage" promise says so. {cap} is `stagesMaxRetentionDays(retentionDays)` from the
 * server (the page passes it in `config.retentionCapDays`); this file never computes or hardcodes it. Set to null to take both sentences out.
 */
export const STAGE_RETENTION_CAP: null | { plannedUnless: (capDays: number) => string; inAnyCase: (capDays: number) => string } = {
  plannedUnless: (capDays) => `We do not delete them before a stage that is planned or open has taken place, unless the ${capDays} days have passed.`,
  inAnyCase: (capDays) => `In any case, we delete them no later than ${capDays} days after your application was created.`,
};

const stagePlannedNotBefore = (capDays?: number) =>
  STAGE_RETENTION_CAP && capDays !== undefined ? STAGE_RETENTION_CAP.plannedUnless(capDays) : "We do not delete them before a stage that is planned or open has taken place.";
const stageCapInAnyCase = (capDays?: number) => (STAGE_RETENTION_CAP && capDays !== undefined ? ` ${STAGE_RETENTION_CAP.inAnyCase(capDays)}` : "");

export const stageKeptFor = (ctx: Ctx & { capDays?: number }) => ({
  lead: `We delete the transcripts, summaries, session signals and your personal details ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application.${stageCapInAnyCase(ctx.capDays)} ${stagePlannedNotBefore(ctx.capDays)} If you are invited to another stage, the ${ctx.days} days start again when that stage ends.`,
  intro: "For audit, we keep a short record. It does not have your name or your answers. It shows:",
  // R16 (rev 6.3): the text follows the code. Creation and link-expiry dates are kept; the plan, titles and stage times are not.
  items: [
    "that an invite for this job existed, when it was created and when its link expires, the stage sessions that were created and the status of each, and the type of each interview (AI or with a person)",
    "the recruiter's decisions and cancellations at each stage, when they were made, and who made them",
    "a log of what was done and when, for example that a stage started, that you made a request, or that your data was deleted and why",
  ],
});
export const stageInShortKept = (ctx: Ctx) =>
  `We delete the transcripts, summaries, session signals and your personal details ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application. You can stop and delete your data at any time, and that deletes it from every stage. “How long it is kept” says what we keep afterwards.`;
/** R3: the stop bullet of "Your choices". */
export const STAGE_CHOICE_STOP =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the transcripts and your personal details from every stage. We keep only the audit record described under “How long it is kept”.";

/** R4: the retention paragraph of the closing page. */
export const stageRetentionAndRights = (ctx: Ctx & { capDays?: number }): Rich => [
  `We delete your transcripts and the notes made from them ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application.${stageCapInAnyCase(ctx.capDays)} If you are invited to another stage, the ${ctx.days} days start again when that stage ends. ${mediaKept(ctx)} For a copy of your data, a correction, or an interview with a person instead, contact `,
  ...(ctx.contact ? [`${ctx.agency}: `, { strong: ctx.contact }, "."] : [`the recruiter at ${ctx.agency}.`]),
];

/** R5: the closing page's next-step paragraphs. The gated and final-stage lines are the single-stage `nextSteps` (D2). */
export const stageFinished = (n: number, m: number) => `Stage ${n} of ${m} is finished`;
export const nextStepsScheduled = (ctx: Ctx, nextN: number, m: number, title: string | undefined, when: string): string[] => [
  `A recruiter at ${ctx.agency} reads the transcript and decides the next step. The AI does not make that decision.`,
  `Your next session, stage ${nextN} of ${m}${title ? `: ${title}` : ""}, is booked for ${when}, your time. It goes ahead only if the recruiter decides that you move on to it. If it does, you are asked for your consent again when it starts. If it does not go ahead, the link for it stops working.`,
];

/** R5: candidate states. `not_open_yet`, `confirming` and `closed` are unchanged approved text; `cancelled` is the R5 text. */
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

/** R7: the whole-application erase confirmation, split as the single-stage one is (question, consequence). Joined with a space it is the approved text. */
export const STAGE_WITHDRAW_QUESTION = "Delete your answers, the transcripts and your personal details from every stage of this application, including stages that have not taken place yet?";
export const STAGE_WITHDRAW_CONSEQUENCE = "Your application in this tool ends, and your links stop working. This cannot be undone. We keep only a short audit record, without your name or your answers.";
/** R7: the withdrawn page of an application with more than one stage. */
export const withdrawnStages = (ctx: Ctx, meetingPlatforms = 0): string[] => [
  // With a meeting stage the R15.3 sentence is part of this page.
  `Your answers, the transcripts and your personal details were deleted from every stage of this application. No assessment will be made from your interviews, and your links no longer work.${meetingPlatforms > 0 ? ` ${stageMeetingPlatformLine(ctx, meetingPlatforms)}` : ""}`,
  // R16 (rev 6.3): what is kept follows the code (no plan, titles or stage times).
  `${ctx.agency} keeps a short audit record. It does not have your name or your answers. It shows that an invite for you existed and when it was created; which stage sessions were created and the status of each; what was done with it, and when, including that you chose to delete your data; and the recruiter's decisions and cancellations, if there were any, with their dates and who made them.`,
  "If you still want to be considered for the role, contact the recruiter. You can close this window now.",
];

/** R8: the meeting-stage consent page's two variants (G2.5 and the agreed status line). */
export const stageMeetingRetention = (ctx: Ctx) =>
  `This tool deletes the transcript and the notes ${ctx.days} days after your last stage ends, or after the agency decides not to continue with your application. It keeps a short audit record without your name or the transcript: what was done and when, and the recruiter's decisions, if there are any. This does not delete anything ${ctx.provider ?? "the meeting platform"} holds in ${ctx.agency}'s account.`;
/**
 * The last three sentences of the agreed status (approved R15.1, owner decision D-S1 / D20), reused on an expired meeting link where the
 * only thing left is to withdraw: withdrawing a meeting stage's agreement ends that stage and deletes that stage only;
 * "Stop and delete my data" erases every stage.
 */
export const STAGE_MEETING_WITHDRAW_EFFECT =
  "If you change your mind, this stage ends. If the transcript was already imported, we delete the transcript and notes from this stage. To delete your data from every stage, use “Stop and delete my data”.";
export const stageMeetingAgreed = (ctx: Ctx) =>
  `You agreed. You can change your mind on this page until the link expires. After that, contact ${contactOrRecruiter(ctx)}. ${STAGE_MEETING_WITHDRAW_EFFECT}`;

/** R15.2: the meeting page after the candidate withdrew an agreement they had given. The stage has ended, so the page never offers "I agree" again. */
export const stageMeetingWithdrawn = (ctx: Ctx) =>
  `You withdrew your agreement. This stage has ended. No transcript from it will be used, and any transcript or notes already held in this tool were deleted. This does not delete your data from other stages, or anything ${ctx.provider ?? "the meeting platform"} holds in ${ctx.agency}'s account. To delete your data from every stage, use “Stop and delete my data”. To take part in this stage after all, contact ${contactOrRecruiter(ctx)}.`;

/** R15.3: added to the erase confirmation, the withdrawn page (and the recruiter confirmation) when any stage is a meeting. */
export const stageMeetingPlatformLine = (ctx: Ctx, platforms = 1) =>
  platforms > 1 ? `This does not delete anything the meeting platforms hold in ${ctx.agency}'s account.` : `This does not delete anything the meeting platform holds in ${ctx.agency}'s account.`;

/** R15.4: one more bullet in the choices of a meeting-stage page, after the stop bullet. */
export const STAGE_MEETING_CHOICE =
  "You can withdraw your agreement to the transcript on this page. That ends this stage and deletes its transcript and notes. It does not delete your other stages.";

/** Shown instead of the lobby or the meeting consent when a stage link has no stage notice version (UI copy, not legal text). Nothing is stored. */
export const STAGE_NOT_READY = {
  title: "This interview cannot start just now",
  text: "Something is not ready on our side. It is not your fault. Please try this link again in a little while.",
} as const;
