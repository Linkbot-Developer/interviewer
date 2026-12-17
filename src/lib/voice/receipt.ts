// STT receipts: the server's signed statement that it transcribed exactly this text, for this candidate, as the answer to interviewer turn seq.
import { createHash } from "node:crypto";
import { purposeKey, safeEqual, sign } from "@/lib/session-token";

export const RECEIPT_TTL_MS = 15 * 60 * 1000;
const MAX_DURATION_MS = 30 * 60 * 1000;
const PURPOSE = "interviewer/stt-receipt/v1";

type Claims = { v: 1; c: string; q: number; h: string; d: number | null; x: number };

type ReceiptCheck = { ok: true; durationMs: number | null } | { ok: false; reason: "malformed" | "signature" | "expired" | "candidate" | "seq" | "text" };

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Signs `base64url(claims).mac` for this exact text, or returns null when no usable SESSION_SECRET is configured. */
export function issueReceipt(input: { candidateId: string; seq: number; text: string; durationMs: number | null; now?: number }): string | null {
  const key = purposeKey(PURPOSE);
  if (!key) return null;
  const claims: Claims = {
    v: 1,
    c: input.candidateId,
    q: input.seq,
    h: digest(input.text),
    d: input.durationMs === null ? null : Math.max(0, Math.min(MAX_DURATION_MS, Math.round(input.durationMs))),
    x: (input.now ?? Date.now()) + RECEIPT_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body, key)}`;
}

/** Checks the signature before reading the payload, then each claim against what the turn expects. */
export function verifyReceipt(receipt: string, expected: { candidateId: string; seq: number; text: string; now?: number }): ReceiptCheck {
  const key = purposeKey(PURPOSE);
  const parts = receipt.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  if (!key || !safeEqual(parts[1], sign(parts[0], key))) return { ok: false, reason: "signature" };
  let claims: Partial<Claims>;
  try {
    claims = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (claims.v !== 1 || typeof claims.c !== "string" || typeof claims.q !== "number" || typeof claims.h !== "string" || typeof claims.x !== "number" || (claims.d !== null && typeof claims.d !== "number")) {
    return { ok: false, reason: "malformed" };
  }
  if (claims.x < (expected.now ?? Date.now())) return { ok: false, reason: "expired" };
  if (claims.c !== expected.candidateId) return { ok: false, reason: "candidate" };
  if (claims.q !== expected.seq) return { ok: false, reason: "seq" };
  if (!safeEqual(claims.h, digest(expected.text))) return { ok: false, reason: "text" };
  return { ok: true, durationMs: claims.d };
}
