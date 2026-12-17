import { appUrl, capabilities, interviewsEnabled, isProduction } from "@/lib/env";
import { recordingReadiness } from "@/lib/recording/availability";
import type { SetupInput } from "./setup-notes";

/** Reads the environment into the input for the setup notes. Server only. */
export function setupInput(privacyContact: string | null | undefined): SetupInput {
  const caps = capabilities();
  return {
    interviewsOff: !interviewsEnabled(),
    demo: !caps.ai,
    appUrlMissing: isProduction() && !appUrl(),
    privacyContactMissing: !privacyContact,
    serverSpeechMissing: !caps.serverTts,
    avatarDegraded: caps.avatarDegraded,
    recordingMissing: recordingReadiness().missing.map((m) => m.reason),
  };
}
