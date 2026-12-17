import { appUrl, capabilities, interviewsEnabled, isProduction } from "@/lib/env";
import { recordingReadiness } from "@/lib/recording/availability";
import type { SetupInput } from "./setup-notes";

/**
 * Reads the environment once for the setup notes. Server only. The dashboard layout uses it for the
 * "Setup needed (n)" line, and the Settings page can use the same call for `SetupList`:
 * `<SetupList {...setupInput(cfg?.privacyContact)} />`.
 */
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
