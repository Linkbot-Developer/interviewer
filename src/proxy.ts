// Gates the recruiter area behind a session cookie and sets a per-request Content-Security-Policy with a nonce on every page.
import { NextResponse, type NextRequest } from "next/server";
import { RECRUITER_COOKIE, verifySessionValue } from "@/lib/session-token";
import { r2UploadOrigin, storeKind } from "@/lib/recording/store-kind";

const PROTECTED = /^\/(dashboard|api\/jobs|api\/candidates|api\/audit|api\/review|api\/lark)(\/|$)/;

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV !== "production";
  const r2Origin = storeKind() === "r2" ? r2UploadOrigin() : null;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self' https://api.simli.ai wss://api.simli.ai${r2Origin ? ` ${r2Origin}` : ""}${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...((process.env.APP_URL ?? "").trim().startsWith("https://") ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const isAction = request.method === "POST" && request.headers.has("next-action");
  if (!isAction && PROTECTED.test(pathname) && !verifySessionValue(request.cookies.get(RECRUITER_COOKIE)?.value)) {
    if (isApi) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (isApi) return NextResponse.next();

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
