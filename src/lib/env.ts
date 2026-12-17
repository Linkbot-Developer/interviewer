// Server-only configuration read from environment variables. Callers learn whether a secret is set, never its value.

export const hasEnv = (name: string) => Boolean(process.env[name]?.trim());

export const models = {
  claudeInterview: () => process.env.CLAUDE_INTERVIEW_MODEL?.trim() || "claude-haiku-5-5",
  claudeAnalysis: () => process.env.CLAUDE_ANALYSIS_MODEL?.trim() || "claude-haiku-5-5",
  /** The same model as the Claude API route: live turns are short spoken lines, where a larger model adds cost and wait, not quality. */
  gatewayInterview: () => process.env.GATEWAY_INTERVIEW_MODEL?.trim() || "anthropic/claude-haiku-5.5",
  gatewayAnalysis: () => process.env.GATEWAY_ANALYSIS_MODEL?.trim() || "anthropic/claude-opus-5.5",
  tts: () => process.env.TTS_MODEL?.trim() || "openai/tts-1",
  ttsVoice: () => process.env.TTS_VOICE?.trim() || "alloy",
  elevenLabsTts: () => process.env.ELEVENLABS_TTS_MODEL?.trim() || "eleven_flash_v2_5",
  elevenLabsStt: () => process.env.ELEVENLABS_STT_MODEL?.trim() || "scribe_v2",
  elevenLabsVoice: () => process.env.ELEVENLABS_VOICE_ID?.trim() || "EXAVITQu4vr4xnSDxMaL",
  stt: () => process.env.STT_MODEL?.trim() || "openai/gpt-4o-mini-transcribe",
};

const hasClaude = () => hasEnv("ANTHROPIC_API_KEY") || hasEnv("ANTHROPIC_AUTH_TOKEN") || hasEnv("ANTHROPIC_PROFILE");
const hasGateway = () => hasEnv("AI_GATEWAY_API_KEY") || hasEnv("VERCEL_OIDC_TOKEN");
const hasElevenLabs = () => hasEnv("ELEVENLABS_API_KEY");

type TtsBackend = "elevenlabs" | "gateway" | "none";
export const ttsBackend = (): TtsBackend => (hasElevenLabs() ? "elevenlabs" : hasGateway() ? "gateway" : "none");

type LlmBackend = "claude" | "gateway" | "none";
export const llmBackend = (): LlmBackend => (hasClaude() ? "claude" : hasGateway() ? "gateway" : "none");

export const isProduction = () => process.env.NODE_ENV === "production";
export const SESSION_SECRET_MIN = 32;
export const sessionSecretOk = () => (process.env.SESSION_SECRET?.trim().length ?? 0) >= SESSION_SECRET_MIN;

const demoAllowed = () => !isProduction() || process.env.ALLOW_DEMO_MODE?.trim().toLowerCase() === "true";
export const interviewsEnabled = () => llmBackend() !== "none" || demoAllowed();

export const appUrl = () => process.env.APP_URL?.trim().replace(/\/+$/, "") || null;

/** Whether the site is reached over HTTPS: going by APP_URL when set, else by production mode. */
export const servedOverHttps = () => {
  const url = appUrl();
  return url ? url.startsWith("https://") : isProduction();
};

type Capabilities = {
  ai: boolean;
  llm: LlmBackend;
  serverTts: boolean;
  serverStt: boolean;
  avatar: "local" | "hosted";
  avatarDegraded: boolean;
  authConfigured: boolean;
};

export function capabilities(): Capabilities {
  const wantsHosted = process.env.AVATAR_PROVIDER?.trim().toLowerCase() === "hosted";
  const hostedReady = hasEnv("HOSTED_AVATAR_API_KEY") && hasEnv("HOSTED_AVATAR_ID");
  const llm = llmBackend();
  const speech = ttsBackend() !== "none";
  return {
    ai: llm !== "none",
    llm,
    serverTts: speech,
    serverStt: speech,
    avatar: wantsHosted && hostedReady && speech ? "hosted" : "local",
    avatarDegraded: wantsHosted && !(hostedReady && speech),
    authConfigured: hasEnv("RECRUITER_EMAIL") && hasEnv("RECRUITER_PASSWORD_HASH") && sessionSecretOk(),
  };
}

export const inviteTtlDays = () => {
  const n = Number(process.env.INVITE_TTL_DAYS);
  return Number.isFinite(n) && n > 0 && n <= 90 ? n : 7;
};

export const NOTICE_VERSION = "2026-12-14.2";
export const STAGES_NOTICE_REV = 4;

export const TTS_CHAR_BUDGET = 80_000;
export const STT_CALL_BUDGET = 150;
export const AVATAR_SESSION_BUDGET = 8;
export const MAX_CANDIDATE_TURNS = 80;
export const MAX_PAUSED_MS = 10 * 60 * 1000;
export const MAX_SESSION_MS = 3 * 60 * 60 * 1000;
export const RESUME_WINDOW_MS = 2 * 60 * 1000;
export const DROP_GAP_MS = 25 * 1000;
