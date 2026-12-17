// The recording store's paths. Every path is rec/<candidateId>/... and is built here, never taken from a client.

import { createHash } from "node:crypto";

const SAFE_PATH = /^rec\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\/?([A-Za-z0-9_-]+\.[a-z0-9]+)?$/;

/** Throws on anything that is not a path this module builds: no "..", no absolute paths, no other prefix. */
export function assertPath(p: string): string {
  if (!SAFE_PATH.test(p) || p.includes("..")) throw new Error("recording store: refused path");
  return p;
}

export const pieceRawPath = (candidateId: string, pieceId: string, ext: string) => assertPath(`rec/${candidateId}/raw/${pieceId}.${ext}`);
export const pieceFilePath = (candidateId: string, pieceId: string) => assertPath(`rec/${candidateId}/${pieceId}.m4s`);
export const candidatePrefix = (candidateId: string) => assertPath(`rec/${candidateId}/`);

/** Bump it when the way the whole file is made changes: every recording then gets a new name. */
const WHOLE_FORMAT = 1;

/** The whole-interview MP4, named by the set of ready pieces it holds. */
export function wholeFilePath(candidateId: string, readyPieceIds: string[]): string {
  const digest = createHash("sha256").update(`v${WHOLE_FORMAT}:${[...readyPieceIds].sort().join(",")}`).digest("hex").slice(0, 16);
  return assertPath(`rec/${candidateId}/interview-${digest}.mp4`);
}

export const isWholeFilePath = (p: string) => /^rec\/[A-Za-z0-9_-]+\/interview-[0-9a-f]{16}\.mp4$/.test(p);
