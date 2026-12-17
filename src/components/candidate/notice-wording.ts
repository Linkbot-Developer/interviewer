/** The candidate notice and device check of a single-stage AI interview, in the approved wording. */
import type { Ctx, Rich } from "./wording";

export const AI_HEADING = "Your interviewer is an AI";
export const AI_INTRO =
  "You will talk with Anna. Anna is an AI interviewer, shown as an animated person. Anna is software, not a human. Anna asks the questions and may ask more questions about your answers. Anna does not decide whether you go on to the next step.";

const TRANSCRIPT_CAPTURED = { lead: "Transcript:", text: "the text of what you and the interviewer say, with timestamps." };

export const CAPTURED: ReadonlyArray<{ lead: string; text: string }> = [
  { lead: "Audio:", text: "a speech service (listed below) turns your voice into text while you talk. We do not save the audio." },
  { lead: "Camera:", text: "we only note whether your camera is on or off. Your video is shown only to you. It is not sent anywhere, recorded or analysed." },
  TRANSCRIPT_CAPTURED,
];

const CAPTURED_RECORDED: ReadonlyArray<{ lead: string; text: string }> = [
  { lead: "Recording:", text: "this interview is recorded: your camera video, your voice and the interviewer's voice. A speech service (listed below) also turns your voice into text while you talk." },
  { lead: "Camera:", text: "the recording includes your camera video. No one analyses it: it is not used to score you or to detect emotions, and no face recognition is done." },
  TRANSCRIPT_CAPTURED,
];

export const captured = (recorded?: boolean) => (recorded ? CAPTURED_RECORDED : CAPTURED);

export const IN_SHORT_MEDIA = "A speech service turns your voice into text while you talk. We do not save your video or audio.";
export const IN_SHORT_MEDIA_RECORDED =
  "This interview is recorded: your camera video and both voices. The recruiter can watch it beside the transcript. A speech service turns your voice into text while you talk.";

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
  `Recruiters at ${ctx.agency} see the result. They may share it with the employer they are hiring for. They get the transcript and an AI-prepared summary with quotes from your answers.${ctx.recorded ? " They can also watch the recording of the interview. No one uses the video to score you." : ""} Only a person can record a decision. The AI cannot.`;

export const AUDIT_INTRO = "For audit, we keep a short record. It does not have your name or your answers. It shows:";

export const keptFor = (ctx: Ctx) => ({
  lead: `We delete the ${ctx.recorded ? "recording, " : ""}transcript, summary, session signals and your personal details ${ctx.days} days after your interview.`,
  intro: AUDIT_INTRO,
  items: [
    "that an invite for this job existed, when it was made and how far it got, and the type of interview (AI or with a person)",
    "the recruiter's decision, if there is one, and who made it",
    "a log of what was done and when, for example that the interview started, that you made a request, or that your data was deleted and why",
  ],
});

export const processorsIntro = (ctx: Ctx) => `These services work on behalf of ${ctx.agency}. They may be located outside your country.`;
export const processorsNone = (ctx: Ctx) => `None in this demonstration: the interviewer is scripted and runs on ${ctx.agency}'s own server.`;

export const CHOICE_VOICE =
  "The interview is spoken. You answer out loud, as in a video call. If you cannot answer by speaking, ask for a different way to answer before you start (contact details below).";
export const CHOICE_STOP =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the transcript and your personal details. We keep only the audit record described under “How long it is kept”.";
const CHOICE_STOP_RECORDED =
  "You can stop at any time. Choose “Stop and delete my data”. We then delete your answers, the recording, the transcript and your personal details. We keep only the audit record described under “How long it is kept”.";
export const choiceStop = (recorded?: boolean) => (recorded ? CHOICE_STOP_RECORDED : CHOICE_STOP);

export const choiceRights = (ctx: Ctx): Rich => [
  "You can ask for a copy of your data, a correction or earlier deletion at any time. For extra time, other changes that help you take part, or an interview with a person instead of the AI, ask before you start, because these are set on your link. ",
  ...(ctx.contact ? [`Contact ${ctx.agency}: `, { strong: ctx.contact }, "."] : [`Contact the recruiter at ${ctx.agency} who sent you this link.`]),
];

export const consentLabel = (ctx: Ctx) =>
  `I understand that an AI will interview me. I agree that my answers are turned into text, summarised and assessed by AI against this role's criteria, and shared with ${ctx.agency}, as described above.`;

export const STOP_CUE = "You can stop and delete your data at any time. “How long it is kept” says what we keep afterwards.";

export const JOIN_ONCE =
  "When you join, the interview starts and your link is used. If your connection drops, open the link again in this same browser within 2 minutes. After that, the interview is closed and you need a new link from the recruiter.";
