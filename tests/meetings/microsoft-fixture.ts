import { vi } from "vitest";
import { json, type Call } from "./fetch-stub";

export const SECRET = "s3cr3t-client-value";
export const TOKEN = "tok-abc.def.ghi";

export const isTokenCall = (call: Call) => call.url.includes("/oauth2/v2.0/token");

export function tokenResponse(): Response {
  return json(200, { access_token: TOKEN, expires_in: 3599, token_type: "Bearer" });
}

export function stubMicrosoftEnv() {
  vi.stubEnv("MS_TENANT_ID", "tenant-1");
  vi.stubEnv("MS_CLIENT_ID", "client-1");
  vi.stubEnv("MS_CLIENT_SECRET", SECRET);
  vi.stubEnv("MS_GRAPH_BASE", "");
  vi.stubEnv("MS_LOGIN_BASE", "");
}
