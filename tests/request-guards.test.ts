import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/db";
import { PayloadTooLarge, clientIp, readBytes } from "@/lib/http";
import { withinLimit } from "@/lib/rate-limit";
import { createSessionValue, verifySessionValue } from "@/lib/session-token";
import { tempDbFile } from "./helpers/app-db";

describe("abuse limits", () => {
  it("rate limits per key in a fixed window shared through the database", async () => {
    const db = await openDb(`file:${tempDbFile("guards")}`);
    const key = `test:${Math.random()}`;
    const t = 1_000_000;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await withinLimit(db, key, 3, 60_000, t + i));
    expect(results).toEqual([true, true, true, false]);
    expect(await withinLimit(db, key, 3, 60_000, t + 60_001)).toBe(true);
  });

  it("refuses an oversized body from its declared length, and from its actual length", async () => {
    const big = new Request("http://x", { method: "POST", body: "a".repeat(5000), headers: { "content-length": "5000" } });
    await expect(readBytes(big, 1000)).rejects.toBeInstanceOf(PayloadTooLarge);
    const lying = new Request("http://x", { method: "POST", body: new Blob(["a".repeat(5000)]).stream(), duplex: "half" } as RequestInit);
    await expect(readBytes(lying, 1000)).rejects.toBeInstanceOf(PayloadTooLarge);
  });

  it("takes the client address from the trusted proxy hop, not from what the client sent", () => {
    const forged = new Headers({ "x-forwarded-for": "1.1.1.1, 9.9.9.9, 203.0.113.7" });
    expect(clientIp(forged)).toBe("direct");
    process.env.TRUSTED_PROXY_HOPS = "1";
    expect(clientIp(forged)).toBe("203.0.113.7");
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(forged)).toBe("9.9.9.9");
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp(new Headers())).toBe("direct");
  });
});

describe("recruiter sessions", () => {
  const env = { RECRUITER_EMAIL: "r@example.com", RECRUITER_PASSWORD_HASH: "aa:bb", SESSION_SECRET: "s".repeat(40) };

  it("stop being valid when the password or email changes", () => {
    Object.assign(process.env, env);
    const value = createSessionValue("r@example.com", "sid1")!;
    expect(verifySessionValue(value)).toEqual({ email: "r@example.com", sessionId: "sid1" });
    process.env.RECRUITER_PASSWORD_HASH = "aa:cc";
    expect(verifySessionValue(value)).toBeNull();
    Object.assign(process.env, env);
    process.env.RECRUITER_EMAIL = "other@example.com";
    expect(verifySessionValue(value)).toBeNull();
  });

  it("are refused when tampered with or signed with a short secret", () => {
    Object.assign(process.env, env);
    const value = createSessionValue("r@example.com", "sid1")!;
    expect(verifySessionValue(`${value.slice(0, -2)}xx`)).toBeNull();
    process.env.SESSION_SECRET = "short";
    expect(createSessionValue("r@example.com", "sid1")).toBeNull();
  });
});
