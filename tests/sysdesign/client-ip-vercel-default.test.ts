// On Vercel every visitor used to share the "direct" rate-limit bucket unless TRUSTED_PROXY_HOPS was set by hand.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientIp } from "@/lib/http";

const h = (xff: string) => new Headers({ "x-forwarded-for": xff });
afterEach(() => vi.unstubAllEnvs());

describe("clientIp default on Vercel", () => {
  it("trusts the one Vercel hop when TRUSTED_PROXY_HOPS is unset", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "");
    vi.stubEnv("VERCEL", "1");
    expect(clientIp(h("203.0.113.9"))).toBe("203.0.113.9");
  });
  it("an explicit 0 still ignores the header", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    vi.stubEnv("VERCEL", "1");
    expect(clientIp(h("203.0.113.9"))).toBe("direct");
  });
  it("ignores the header off Vercel when unset", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "");
    vi.stubEnv("VERCEL", "");
    expect(clientIp(h("203.0.113.9"))).toBe("direct");
  });
});
