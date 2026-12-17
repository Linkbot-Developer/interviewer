// Stand-ins for the Anthropic SDK and the AI SDK: each records the request and streams the scripted reply word by word.
import { directiveOf, type RecordedCall } from "./cost-model";
import { reply } from "./fixture";

type Params = RecordedCall["params"];

export const sdk = {
  calls: [] as (RecordedCall & { startedAt: number })[],
  reply,
  offered: 0,
  pulled: 0,
  closedEarly: 0,
};

export function chunks(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

/** Streams the reply to a request one word at a time and counts the words offered, read and left unread. */
function wordStream<T>(params: Params, wrap: (word: string) => T, onEnd: () => void = () => {}): AsyncIterable<T> {
  const parts = chunks(sdk.reply(directiveOf(params)));
  sdk.offered += parts.length;
  return {
    [Symbol.asyncIterator]() {
      let i = 0;
      return {
        next: async () => {
          if (i >= parts.length) {
            onEnd();
            return { done: true, value: undefined };
          }
          sdk.pulled += 1;
          return { done: false, value: wrap(parts[i++]!) };
        },
        return: async () => {
          if (i < parts.length) sdk.closedEarly += 1;
          i = parts.length;
          return { done: true, value: undefined };
        },
      };
    },
  };
}

export function fakeAnthropic() {
  class APIError extends Error {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class RateLimitError extends APIError {}
  class Anthropic {
    static APIError = APIError;
    static AuthenticationError = AuthenticationError;
    static PermissionDeniedError = PermissionDeniedError;
    static RateLimitError = RateLimitError;
    beta = {
      messages: {
        stream: (params: Params) => {
          sdk.calls.push({ backend: "claude", params, startedAt: Date.now() });
          const message = { stop_reason: "end_turn", model: params.model, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
          const state = { currentMessage: message as typeof message | undefined, receivedMessages: [] as (typeof message)[] };
          const words = wordStream(params, (text) => ({ type: "content_block_delta", delta: { type: "text_delta", text } }), () => {
            state.currentMessage = undefined;
            state.receivedMessages = [message];
          });
          return Object.assign(state, words, { abort() {}, finalMessage: async () => message });
        },
        parse: async () => {
          throw new Error("report generation is measured by its own owner");
        },
      },
    };
  }
  return { default: Anthropic };
}

export function fakeAi() {
  return {
    generateText: async () => {
      throw new Error("structured generation is not measured here");
    },
    streamText: (opts: Params) => {
      sdk.calls.push({ backend: "gateway", params: opts, startedAt: Date.now() });
      return {
        usage: Promise.resolve({ inputTokens: 0, outputTokens: 0, inputTokenDetails: {}, outputTokenDetails: {} }),
        textStream: wordStream(opts, (word) => word),
      };
    },
  };
}
