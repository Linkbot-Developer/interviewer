import { createHmac, randomBytes } from "node:crypto";
import { sessionSecretOk } from "../env";

export const SECOND_RATING_SHARE = 0.2;

const PURPOSE = "interviewer/second-rating-draw/v1";
let processKey: Buffer | undefined;

/** A key derived from SESSION_SECRET, or a random per-process key when the secret is unusable. */
function drawKey(): Buffer {
  if (sessionSecretOk()) return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PURPOSE).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

/** A number in [0, 1) from the candidate id and the deployment's key. The interview is drawn for a second rating when it is below SECOND_RATING_SHARE. */
export function secondRatingDraw(candidateId: string): number {
  return createHmac("sha256", drawKey()).update(candidateId).digest().readUIntBE(0, 6) / 2 ** 48;
}
