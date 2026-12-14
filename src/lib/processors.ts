import { createHash } from "node:crypto";
import { databaseUrl } from "./db";
import { NOTICE_VERSION, capabilities, models, ttsBackend } from "./env";
import { CALENDARS, calendarMissing } from "./meetings/calendar";
import { MEETING_NOTICE_VERSION } from "./meetings/import";
import type { CalendarProvider } from "./meetings/types";

/** A third party that receives candidate data in the current configuration. */
export type Processor = { name: string; receives: string; when: "always" | "voice" };

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  elevenlabs: "ElevenLabs",
  deepgram: "Deepgram",
  groq: "Groq",
  mistral: "Mistral",
  xai: "xAI",
};

/** Named as the candidate would know them; the invitation arrives from this provider's calendar. */
const CALENDAR_PROCESSORS: Record<CalendarProvider, string> = {
  lark: "Lark Calendar",
  google: "Google Calendar",
  microsoft: "Microsoft Outlook calendar",
};

/** "openai/tts-1" -> "OpenAI"; unknown prefixes are shown as written. */
function providerOf(slug: string): string {
  const prefix = slug.split("/")[0] ?? slug;
  return PROVIDER_NAMES[prefix.toLowerCase()] ?? prefix;
}

/**
 * The list shown to candidates before they consent, built from what is
 * actually configured so the notice cannot drift from the deployment.
 */
export function processors(): Processor[] {
  const caps = capabilities();
  const list: Processor[] = [];
  // Vercel also routes model and speech calls when they go through the AI Gateway.
  const gateway = caps.llm === "gateway" || ((caps.serverTts || caps.serverStt) && ttsBackend() === "gateway");
  list.push({
    name: gateway ? "Vercel (hosting, and routing of AI model calls)" : "Vercel (hosting)",
    receives: gateway
      ? "everything you send to this site, including your answers and your network address, because it runs the site; and the text or audio it passes on to the AI model and speech services"
      : "everything you send to this site, including your answers and your network address, because it runs the site",
    when: "always",
  });
  // Only whether a remote database is configured is checked; its address is never shown.
  if (!databaseUrl().startsWith("file:")) {
    list.push({ name: "Turso (database)", receives: "what is stored about your interview: your name, email address, the transcript, the summary and the reviewer's notes", when: "always" });
  }
  if (caps.llm === "claude") {
    list.push({ name: "Anthropic (Claude AI model)", receives: "the text of the conversation and the job description, to run the interview and prepare the summary", when: "always" });
  } else if (caps.llm === "gateway") {
    const provider = providerOf(models.gatewayInterview());
    list.push({ name: `${provider} AI model, reached through Vercel AI Gateway`, receives: "the text of the conversation and the job description, to run the interview and prepare the summary", when: "always" });
  }
  if (caps.serverTts) {
    const name = ttsBackend() === "elevenlabs" ? "ElevenLabs" : `${providerOf(models.tts())}, reached through Vercel AI Gateway`;
    list.push({ name, receives: "the text of the interviewer's questions, to turn it into speech", when: "voice" });
  }
  list.push({
    name: "Your browser's speech service (Google in Chrome, Apple in Safari, Microsoft in Edge)",
    receives: "your microphone audio while you answer, to turn it into text",
    when: "voice",
  });
  if (caps.serverStt) {
    const name = ttsBackend() === "elevenlabs" ? "ElevenLabs" : `${providerOf(models.stt())}, reached through Vercel AI Gateway`;
    list.push({ name, receives: "your microphone audio, only if your browser has no speech service of its own", when: "voice" });
  }
  if (caps.avatar === "hosted") {
    list.push({ name: "Simli (animated interviewer)", receives: "the interviewer's speech audio and your network address. Your camera and microphone are not sent to it", when: "voice" });
  }
  for (const provider of Object.keys(CALENDARS) as CalendarProvider[]) {
    if (calendarMissing(provider).length > 0) continue;
    list.push({ name: CALENDAR_PROCESSORS[provider], receives: "your name, email address and interview link, to send you the interview invitation", when: "always" });
  }
  return list;
}

/**
 * The sentence the notice gives about where these services are. No region is pinned, so it is fixed text; it is
 * part of the version hash so that a change made here (for example when a region is pinned) changes the version.
 * The lobby's own copy of the sentence (components/candidate/wording.ts) is not tracked by this.
 */
const REGION_LINE = "They may be located outside your country.";

/** First 8 hex characters of a hash of what the notice says about who receives the data, in a stable order. */
function noticeFingerprint(): string {
  const lines = processors()
    .map((p) => `${p.when}|${p.name}|${p.receives}`)
    .sort();
  return createHash("sha256").update([...lines, REGION_LINE].join("\n")).digest("hex").slice(0, 8);
}

/**
 * The notice version that identifies the text a candidate sees: the constant plus a hash of the processor list.
 * Turning a key on (a model, speech, avatar, a calendar) changes what the candidate agrees to, so it changes this.
 */
export const effectiveNoticeVersion = () => `${NOTICE_VERSION}#${noticeFingerprint()}`;
/** The same for the meeting transcript notice, which shows the same processor list. */
export const effectiveMeetingNoticeVersion = () => `${MEETING_NOTICE_VERSION}#${noticeFingerprint()}`;

/**
 * Transitional switch. While true, a client value equal to the bare constant is accepted as well as the effective
 * one (a page built before the lobby sent effective*NoticeVersion() sends the bare constant); the server always
 * stores the effective value. False since uiux f4 landed: the lobby and the meeting page send the effective value,
 * and a bare constant no longer proves the candidate saw the current processor list.
 */
export const ACCEPT_BARE_NOTICE_VERSION = false;

export function clientNoticeMatches(client: string, effective: string, bare: string, acceptBare: boolean): boolean {
  return client === effective || (acceptBare && client === bare);
}
