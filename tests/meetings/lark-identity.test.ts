import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getRecruiter: vi.fn() }));

const SECRET = "unit-test-secret-that-is-long-enough-000001";
let identity: typeof import("@/lib/meetings/lark-identity");

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("APP_URL", "");
  vi.resetModules();
  identity = await import("@/lib/meetings/lark-identity");
});
afterEach(() => vi.unstubAllEnvs());

const later = () => Date.now() + 60_000;

describe("the signed identity cookie", () => {
  it("round-trips a person and the session it belongs to", () => {
    const token = identity.seal({ k: "id", sid: "s1", id: "ou_alice", name: "Alice Tan", exp: later() })!;
    expect(identity.unseal(token)).toMatchObject({ k: "id", sid: "s1", id: "ou_alice", name: "Alice Tan" });
  });

  it("refuses a changed body, a changed signature, a stranger's token and junk", () => {
    const token = identity.seal({ k: "id", sid: "s1", id: "ou_alice", name: "Alice", exp: later() })!;
    const [body, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ k: "id", sid: "s1", id: "ou_boss", name: "Boss", exp: later() })).toString("base64url");
    expect(identity.unseal(`${forged}.${mac}`)).toBeNull();
    expect(identity.unseal(`${body}.${mac!.slice(0, -2)}AA`)).toBeNull();
    expect(identity.unseal(`${body}.${mac}.extra`)).toBeNull();
    expect(identity.unseal("garbage")).toBeNull();
    expect(identity.unseal(undefined)).toBeNull();
    expect(identity.unseal("")).toBeNull();
  });

  it("refuses an expired one", () => {
    const token = identity.seal({ k: "id", sid: "s1", id: "ou_alice", name: "Alice", exp: Date.now() - 1 })!;
    expect(identity.unseal(token)).toBeNull();
  });

  it("is not valid under another SESSION_SECRET", async () => {
    const token = identity.seal({ k: "id", sid: "s1", id: "ou_alice", name: "Alice", exp: later() })!;
    vi.stubEnv("SESSION_SECRET", "another-secret-that-is-long-enough-00000002");
    vi.resetModules();
    const other = await import("@/lib/meetings/lark-identity");
    expect(other.unseal(token)).toBeNull();
  });

  it("cannot be made at all without a usable SESSION_SECRET", async () => {
    vi.stubEnv("SESSION_SECRET", "short");
    vi.resetModules();
    const weak = await import("@/lib/meetings/lark-identity");
    expect(weak.seal({ k: "id", sid: "s1", id: "ou_alice", name: "Alice", exp: later() })).toBeNull();
  });
});

describe("safeNext", () => {
  it("keeps paths on this site", () => {
    expect(identity.safeNext("/dashboard/jobs/abc")).toBe("/dashboard/jobs/abc");
    expect(identity.safeNext("/dashboard/interviews?show=all")).toBe("/dashboard/interviews?show=all");
  });

  it("falls back for another host, a protocol-relative link, a backslash trick, a control character, nothing, or something huge", () => {
    for (const bad of ["https://evil.example/x", "//evil.example", "/\\evil.example", "/ok\n/evil", "javascript:alert(1)", "", null, undefined, "/" + "a".repeat(300)]) {
      expect(identity.safeNext(bad as string | null | undefined)).toBe(identity.DEFAULT_NEXT);
    }
  });
});

describe("larkRedirectUri", () => {
  it("uses APP_URL when it is set, never the request", () => {
    vi.stubEnv("APP_URL", "https://interviewer.example.com/");
    expect(identity.larkRedirectUri("https://evil.example")).toBe("https://interviewer.example.com/api/lark/callback");
  });

  it("falls back to the request origin only when APP_URL is not set", () => {
    expect(identity.larkRedirectUri("http://localhost:3000")).toBe("http://localhost:3000/api/lark/callback");
  });
});
