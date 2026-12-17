import { createHash } from "node:crypto";
import { databaseUrl } from "./db";
import { NOTICE_VERSION, capabilities, models, ttsBackend } from "./env";
import { CALENDARS, calendarMissing } from "./meetings/calendar";
import { MEETING_NOTICE_VERSION } from "./meetings/import";
import type { CalendarProvider } from "./meetings/types";

type Processor = { name: string; receives: string; when: "always" | "voice" };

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

const CALENDAR_PROCESSORS: Record<CalendarProvider, string> = {
  lark: "Lark Calendar",
  google: "Google Calendar",
  microsoft: "Microsoft Outlook calendar",
};

const VERCEL_RECEIVES = "everything you send to this site, including your answers and your network address, because it runs the site";
const MODEL_RECEIVES = "the text of the conversation and the job description, to run the interview and prepare the summary";
const REGION_LINE = "They may be located outside your country.";

function providerOf(slug: string): string {
  const prefix = slug.split("/")[0] ?? slug;
  return PROVIDER_NAMES[prefix.toLowerCase()] ?? prefix;
}

const speechProcessor = (viaElevenLabs: boolean, gatewaySlug: string) => (viaElevenLabs ? "ElevenLabs" : `${providerOf(gatewaySlug)}, reached through Vercel AI Gateway`);

/** Third parties that receive candidate data under the current configuration, as the candidate notice lists them. */
export function processors(): Processor[] {
  const caps = capabilities();
  const speechBackend = ttsBackend();
  const viaElevenLabs = speechBackend === "elevenlabs";
  const gateway = caps.llm === "gateway" || ((caps.serverTts || caps.serverStt) && speechBackend === "gateway");
  const list: Processor[] = [
    {
      name: gateway ? "Vercel (hosting, and routing of AI model calls)" : "Vercel (hosting)",
      receives: gateway ? `${VERCEL_RECEIVES}; and the text or audio it passes on to the AI model and speech services` : VERCEL_RECEIVES,
      when: "always",
    },
  ];
  if (!databaseUrl().startsWith("file:")) {
    list.push({ name: "Turso (database)", receives: "what is stored about your interview: your name, email address, the transcript, the summary and the reviewer's notes", when: "always" });
  }
  if (caps.llm === "claude") {
    list.push({ name: "Anthropic (Claude AI model)", receives: MODEL_RECEIVES, when: "always" });
  } else if (caps.llm === "gateway") {
    list.push({ name: `${providerOf(models.gatewayInterview())} AI model, reached through Vercel AI Gateway`, receives: MODEL_RECEIVES, when: "always" });
  }
  if (caps.serverTts) {
    list.push({ name: speechProcessor(viaElevenLabs, models.tts()), receives: "the text of the interviewer's questions, to turn it into speech", when: "voice" });
  }
  list.push({
    name: "Your browser's speech service (Google in Chrome, Apple in Safari, Microsoft in Edge)",
    receives: "your microphone audio while you answer, to turn it into text",
    when: "voice",
  });
  if (caps.serverStt) {
    list.push({ name: speechProcessor(viaElevenLabs, models.stt()), receives: "your microphone audio, only if your browser has no speech service of its own", when: "voice" });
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

/** First 8 hex characters of a SHA-256 over the sorted processor lines and the region sentence. */
function noticeFingerprint(): string {
  const lines = processors()
    .map((p) => `${p.when}|${p.name}|${p.receives}`)
    .sort();
  return createHash("sha256").update([...lines, REGION_LINE].join("\n")).digest("hex").slice(0, 8);
}

/** The candidate notice version: NOTICE_VERSION plus a fingerprint of the processor list. */
export const effectiveNoticeVersion = () => `${NOTICE_VERSION}#${noticeFingerprint()}`;
export const effectiveMeetingNoticeVersion = () => `${MEETING_NOTICE_VERSION}#${noticeFingerprint()}`;

export const ACCEPT_BARE_NOTICE_VERSION = false;

export function clientNoticeMatches(client: string, effective: string, bare: string, acceptBare: boolean): boolean {
  return client === effective || (acceptBare && client === bare);
}
