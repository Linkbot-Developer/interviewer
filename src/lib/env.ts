// Server-only capability detection. Values of secrets never leave this module;
// callers only learn whether something is configured.

const has = (name: string) => Boolean(process.env[name]?.trim());

// Text generation prefers the Claude API (official Anthropic SDK). The Vercel AI
// Gateway is the second choice for text and the only route for speech models.
// Claude ids are Claude API model ids; gateway slugs come from the gateway
// catalogue (GET https://ai-gateway.vercel.sh/v1/models).
export const models = {
  claudeInterview: () => process.env.CLAUDE_INTERVIEW_MODEL?.trim() || "claude-haiku-5-5",
  claudeAnalysis: () => process.env.CLAUDE_ANALYSIS_MODEL?.trim() || "claude-haiku-5-5",
  /** The same model as the Claude API route: live turns are short spoken lines, where a larger model adds cost and wait, not quality. */
  gatewayInterview: () => process.env.GATEWAY_INTERVIEW_MODEL?.trim() || "anthropic/claude-haiku-5.5",
  gatewayAnalysis: () => process.env.GATEWAY_ANALYSIS_MODEL?.trim() || "anthropic/claude-opus-5.5",
  tts: () => process.env.TTS_MODEL?.trim() || "openai/tts-1",
  ttsVoice: () => process.env.TTS_VOICE?.trim() || "alloy",
  /** ElevenLabs (direct, not through the gateway, which does not list ElevenLabs speech models). */
  elevenLabsTts: () => process.env.ELEVENLABS_TTS_MODEL?.trim() || "eleven_flash_v2_5",
  /** Default: "Sarah", a built-in female voice (free plans cannot use voice-library voices through the API). */
  elevenLabsStt: () => process.env.ELEVENLABS_STT_MODEL?.trim() || "scribe_v2",
  elevenLabsVoice: () => process.env.ELEVENLABS_VOICE_ID?.trim() || "EXAVITQu4vr4xnSDxMaL",
  stt: () => process.env.STT_MODEL?.trim() || "openai/gpt-4o-mini-transcribe",
};

/** Credentials the Anthropic SDK resolves on its own (key, auth token, or a named profile). */
export const hasClaude = () => has("ANTHROPIC_API_KEY") || has("ANTHROPIC_AUTH_TOKEN") || has("ANTHROPIC_PROFILE");
/** The gateway authenticates with an API key, or an OIDC token when deployed on Vercel. */
export const hasGateway = () => has("AI_GATEWAY_API_KEY") || has("VERCEL_OIDC_TOKEN");

/** Speech straight from ElevenLabs. Takes precedence over the gateway for text to speech. */
export const hasElevenLabs = () => has("ELEVENLABS_API_KEY");
export type TtsBackend = "elevenlabs" | "gateway" | "none";
export const ttsBackend = (): TtsBackend => (hasElevenLabs() ? "elevenlabs" : hasGateway() ? "gateway" : "none");

export type LlmBackend = "claude" | "gateway" | "none";
export const llmBackend = (): LlmBackend => (hasClaude() ? "claude" : hasGateway() ? "gateway" : "none");

export const isProduction = () => process.env.NODE_ENV === "production";
/** The session secret signs recruiter cookies; a short one can be brute-forced offline. */
export const SESSION_SECRET_MIN = 32;
export const sessionSecretOk = () => (process.env.SESSION_SECRET?.trim().length ?? 0) >= SESSION_SECRET_MIN;

/**
 * Demo mode (template guide, scripted interviewer, heuristic scores) is for
 * trying the product out. In production it must be switched on deliberately,
 * so a missing or expired model key can never put real candidates through it.
 */
export const demoAllowed = () => !isProduction() || process.env.ALLOW_DEMO_MODE?.trim().toLowerCase() === "true";
/** Whether candidates may be invited and interviewed right now. */
export const interviewsEnabled = () => llmBackend() !== "none" || demoAllowed();

/** Public base URL for invite links. Required in production so links never follow a spoofed Host header. */
export const appUrl = () => process.env.APP_URL?.trim().replace(/\/+$/, "") || null;
/**
 * Whether the site is reached over HTTPS, going by APP_URL. HTTPS-only behaviour (Secure cookies,
 * upgrading requests) breaks the site when it is served over plain http, for example on a
 * laptop or a local network, so it follows the real address rather than the build mode.
 */
export const servedOverHttps = () => (appUrl() ? appUrl()!.startsWith("https://") : isProduction());

export type Capabilities = {
  ai: boolean;
  llm: LlmBackend;
  serverTts: boolean;
  serverStt: boolean;
  avatar: "local" | "hosted";
  /** Hosted avatar was requested but its key or avatar id is missing. */
  avatarDegraded: boolean;
  authConfigured: boolean;
};

export function capabilities(): Capabilities {
  const wantsHosted = process.env.AVATAR_PROVIDER?.trim().toLowerCase() === "hosted";
  const hostedReady = has("HOSTED_AVATAR_API_KEY") && has("HOSTED_AVATAR_ID");
  const llm = llmBackend();
  const speech = ttsBackend() !== "none";
  return {
    ai: llm !== "none",
    llm,
    serverTts: speech,
    serverStt: ttsBackend() !== "none",
    // The hosted avatar lip-syncs to our own TTS audio, so it also needs server TTS.
    avatar: wantsHosted && hostedReady && speech ? "hosted" : "local",
    avatarDegraded: wantsHosted && !(hostedReady && speech),
    authConfigured: has("RECRUITER_EMAIL") && has("RECRUITER_PASSWORD_HASH") && sessionSecretOk(),
  };
}

export const inviteTtlDays = () => {
  const n = Number(process.env.INVITE_TTL_DAYS);
  return Number.isFinite(n) && n > 0 && n <= 90 ? n : 7;
};

/** Bump when the wording of the candidate notice in the lobby changes. Stored with each consent. */
export const NOTICE_VERSION = "2026-12-14.2";

/**
 * Revision of the multi-stage notice text (approved wording R1 to R8). A session whose application has more than one
 * stage stores its consent under `<effective notice version>#stages.<this>`. Bump it, in the same release as the text,
 * whenever any of that text changes in meaning. Single-stage links are not affected by it.
 */
export const STAGES_NOTICE_REV = 4;

/** Ceilings per interview on paid speech and avatar calls. */
export const TTS_CHAR_BUDGET = 80_000;
export const STT_CALL_BUDGET = 150;
export const AVATAR_SESSION_BUDGET = 8;
/** Most candidate answers an interview will accept before it is brought to a close. */
export const MAX_CANDIDATE_TURNS = 80;
/** Total reconnect time that pauses the clock; drops beyond this count against the interview. */
export const MAX_PAUSED_MS = 10 * 60 * 1000;
/** Absolute ceiling on a session, whatever the clock says. */
export const MAX_SESSION_MS = 3 * 60 * 60 * 1000;

/** How long a dropped candidate connection may be away and still resume. */
export const RESUME_WINDOW_MS = 2 * 60 * 1000;
/** A gap between heartbeats longer than this counts as a dropped connection. */
export const DROP_GAP_MS = 25 * 1000;
