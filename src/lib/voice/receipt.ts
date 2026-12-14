import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sessionSecretOk } from "@/lib/env";

// A receipt is the server's statement "I transcribed exactly this text, for this candidate, as the
// answer to this question". /api/stt issues it; the turn engine is the only place that accepts it.
// Format: base64url(JSON claims) + "." + base64url(HMAC-SHA256). It is not stored anywhere:
// a receipt is used once because it names the interviewer turn being answered, and the turns
// table allows exactly one candidate answer after each interviewer turn.

export const RECEIPT_TTL_MS = 15 * 60 * 1000;
/** Same ceiling as the turn body's durationMs. */
const MAX_DURATION_MS = 30 * 60 * 1000;
const PURPOSE = "interviewer/stt-receipt/v1";

type Claims = { v: 1; c: string; q: number; h: string; d: number | null; x: number };

export type ReceiptFailure = "malformed" | "signature" | "expired" | "candidate" | "seq" | "text";
export type ReceiptCheck = { ok: true; durationMs: number | null } | { ok: false; reason: ReceiptFailure };

/** A key of its own, so the raw SESSION_SECRET never signs anything a client can see. */
function receiptKey(): Buffer | null {
  if (!sessionSecretOk()) return null;
  return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PURPOSE).digest();
}

const mac = (key: Buffer, body: string) => createHmac("sha256", key).update(body).digest("base64url");
const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const sameString = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Returns null when no usable SESSION_SECRET is configured; the answer is then stored as "device".
 * `text` must be exactly what the client will be given and will send back.
 */
export function issueReceipt(input: { candidateId: string; seq: number; text: string; durationMs: number | null; now?: number }): string | null {
  const key = receiptKey();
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
  return `${body}.${mac(key, body)}`;
}

/** Checks the signature first, so nothing in an unsigned payload is read, then each claim. */
export function verifyReceipt(receipt: string, expected: { candidateId: string; seq: number; text: string; now?: number }): ReceiptCheck {
  const key = receiptKey();
  const parts = receipt.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  if (!key || !sameString(parts[1], mac(key, parts[0]))) return { ok: false, reason: "signature" };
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
  if (!sameString(claims.h, digest(expected.text))) return { ok: false, reason: "text" };
  return { ok: true, durationMs: claims.d };
}
