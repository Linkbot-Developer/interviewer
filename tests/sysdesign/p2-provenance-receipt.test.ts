import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { RECEIPT_TTL_MS, issueReceipt, verifyReceipt } from "@/lib/voice/receipt";

const SECRET = "provenance-test-secret-0123456789abcdef";

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
});

describe("receipt module", () => {
  it("signs with a key derived from SESSION_SECRET, not with the secret itself", () => {
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: null })!;
    const [body, mac] = receipt.split(".");
    expect(mac).not.toBe(createHmac("sha256", SECRET).update(body!).digest("base64url"));
  });

  it("does not verify under a different SESSION_SECRET", () => {
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: null })!;
    process.env.SESSION_SECRET = "a-completely-different-secret-0123456789";
    expect(verifyReceipt(receipt, { candidateId: "c1", seq: 1, text: "hi" })).toEqual({ ok: false, reason: "signature" });
  });

  it("names the failed check for the server log", () => {
    const now = Date.now();
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: 500, now })!;
    const base = { candidateId: "c1", seq: 1, text: "hi", now };
    expect(verifyReceipt(receipt, base)).toEqual({ ok: true, durationMs: 500 });
    expect(verifyReceipt(receipt, { ...base, candidateId: "c2" })).toEqual({ ok: false, reason: "candidate" });
    expect(verifyReceipt(receipt, { ...base, seq: 2 })).toEqual({ ok: false, reason: "seq" });
    expect(verifyReceipt(receipt, { ...base, text: "hi!" })).toEqual({ ok: false, reason: "text" });
    expect(verifyReceipt(receipt, { ...base, now: now + RECEIPT_TTL_MS + 1 })).toEqual({ ok: false, reason: "expired" });
    expect(verifyReceipt("x", base)).toEqual({ ok: false, reason: "malformed" });
  });
});
