import { headers } from "next/headers";
import { appUrl, isProduction } from "@/lib/env";

/** The request's origin, from the forwarded or plain host and protocol headers. */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/** Base URL for links: APP_URL, else the request's origin outside production, else null. */
export async function baseUrl(): Promise<string | null> {
  const configured = appUrl();
  if (configured) return configured;
  if (isProduction()) return null;
  return requestOrigin();
}
