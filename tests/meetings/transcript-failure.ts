import { expect } from "vitest";
import type { TranscriptError } from "@/lib/meetings/transcript-types";

/** Awaits a call that must reject with the TranscriptError class of the currently loaded modules, and returns it. */
export async function transcriptFailure(promise: Promise<unknown>): Promise<TranscriptError> {
  const settled = promise.then(
    () => {
      throw new Error("expected a TranscriptError");
    },
    (e: unknown) => e,
  );
  const { TranscriptError } = await import("@/lib/meetings/transcript-types");
  const err = await settled;
  expect(err).toBeInstanceOf(TranscriptError);
  return err as TranscriptError;
}
