import { createHmac, randomBytes } from "node:crypto";
import { sessionSecretOk } from "../env";

/** Share of interviews that get a blind second rating. */
export const SECOND_RATING_SHARE = 0.2;

const PURPOSE = "interviewer/second-rating-draw/v1";
let processKey: Buffer | undefined;

/** Derived from SESSION_SECRET with a purpose label; a random per-process key when the secret is unusable (scripts, tests). */
function drawKey(): Buffer {
  if (sessionSecretOk()) return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PURPOSE).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

/**
 * A number in [0, 1) that depends only on the candidate id and the deployment's key, so the draw
 * is reproducible and cannot be steered by anyone who does not hold the key. An interview is
 * picked for a second rating when this is below SECOND_RATING_SHARE.
 */
export function secondRatingDraw(candidateId: string): number {
  return createHmac("sha256", drawKey()).update(candidateId).digest().readUIntBE(0, 6) / 2 ** 48;
}
