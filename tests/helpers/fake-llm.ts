import { vi } from "vitest";

class LlmUnavailable extends Error {
  constructor(public reason: string) {
    super(reason);
  }
}

/** A stand-in for @/lib/llm: structured generation is unconfigured and replies come from `streamReply`. */
export const fakeLlm = (streamReply: (input: never) => AsyncGenerator<string>) => ({
  LlmUnavailable,
  generateStructured: vi.fn(async () => {
    throw new LlmUnavailable("not_configured");
  }),
  streamReply,
});
